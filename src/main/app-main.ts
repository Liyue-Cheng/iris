/**
 * @file src/main/app-main.ts
 * @purpose Electron main-process implementation: settings init → window → IPC.
 *
 * Loaded lazily by index.ts ONLY in the instance that won the single-instance
 * lock. The losing instance never imports this module, so it never resolves
 * the externalized native backend (node-pty / @xterm / chokidar) — that
 * resolution reads package.json files out of the per-launch portable temp dir,
 * and racing it against the loser's own teardown (which deletes that temp dir)
 * was crashing the second launch with an ESM `package.json` ENOENT. Keeping the
 * loser featherweight (index.ts imports only `electron`) removes the race.
 *
 * Multi-window is unchanged: the loser still calls requestSingleInstanceLock in
 * index.ts (that is what fires our `second-instance` event), and we open the new
 * window here in the winning main process — VS Code's one-main-process model.
 */
import { app, autoUpdater, BrowserWindow, dialog, Notification, screen, session as electronSession, shell } from 'electron';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { CommandTrustStore } from './command-trust';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { JsonStore } from './persistence';
import {
  projectRootsForStartup,
  SettingsManager,
  appDataDir,
  settingsFilePath,
} from './settings-manager';
import { ProjectManager } from './project-manager';
import { GitManager } from './git-manager';
import { TerminalSessionManager } from './terminal-session-manager';
import { IrisAgentSessionManager } from './agent/session-manager';
import { irisPiAgentDir, summarizeIrisAgentHistory } from './agent/pi-adapter';
import { countBusySessions, type SessionLifecycleParticipant } from './session-lifecycle';
import { ensureFocusScriptCurrent } from './agent-injection';
import { registerIpcHandler, registerIpcHandlers, wireBroadcasts } from './ipc';
import {
  allContexts,
  persistOpenRoots,
  registerContext,
  removeContext,
  type WindowContext,
} from './window-context';
import { getBuildType } from './build-type';
import { BUILD_ID } from '@shared/build-info';
import { logger } from './logger';
import { CHANNELS, EVENTS } from '@shared/protocol';
import { themeBaseColors } from '@shared/theme-colors';
import { initializeMainI18n, mainT } from './i18n';
import { serializeIpcError } from './ipc-error';
import { describeError } from './error-description';
import { wireRendererLifecycle, beginWindowShutdown } from './window-lifecycle';
import { externalUrl } from './app-info';
import { createAppUpdater } from './app-updater';
import { prepareUpdateClose } from './update-close';
import { wireWindowClose } from './window-close';
import { sendToWindow } from './window-send';
import { createPlatformServices } from './platform';
import { childEnvironment } from './platform/child-env';
import { DesktopNotifier, parseNotificationRequest } from './desktop-notifier';
import type { DesktopNotificationShowResult, DesktopNotificationTestResult } from '@shared/types';
import { guardPreviewNavigation, installHtmlDocProtocol, revokeHtmlPreview } from './html-doc-protocol';
import type { ServiceHealthChangedEvent } from '@shared/app-error';

const __dirname = dirname(fileURLToPath(import.meta.url));
const isDev = !!process.env.ELECTRON_RENDERER_URL;
const PROCESS_CRASH_CLEANUP_TIMEOUT_MS = 8000;
const platformServices = createPlatformServices();

// NO GPU intervention here on purpose. The portable multi-window corruption
// (issue 2026-06-23-多窗口多项目) was traced to a portable-only GPU switch, NOT
// the window code — so portable now runs with the exact GPU config as the
// known-good installed build. Do not reintroduce `disableHardwareAcceleration`
// or `disable-gpu-shader-disk-cache`; see the issue doc for the full forensics.

// Dev/installed isolation (independent userData → independent single-instance
// lock + Chromium caches) now happens in index.ts BEFORE requestSingleInstanceLock:
// the lock is keyed on the userData dir, so the override must precede the lock.
// Doing it here was too late — the loser had already forwarded its argv and quit,
// leaving dev sharing the installed build's lock
// (issue 2026-06-25-开发版与安装版实例隔离).

logger.info(
  'boot',
  `app-main loaded pid=${process.pid} build=${getBuildType()} buildId=${BUILD_ID} userData=${app.getPath('userData')}`,
);

/** Find a project folder among a second launch's argv (e.g. `iris C:\proj`).
 *  Scans args after the exe for one that resolves to an existing directory,
 *  skipping the portable temp extraction dir and the OS temp root so a bare
 *  portable re-launch never binds the new window to a throwaway temp path
 *  (which would vanish under the new window and break its terminal's cwd). */
function parseProjectRootFromArgv(argv: string[], cwd: string): string | null {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR ?? null;
  const tempRoot = tmpdir();
  const underVolatileDir = (abs: string): boolean => {
    const norm = abs.toLowerCase();
    if (norm.startsWith(tempRoot.toLowerCase())) return true;
    if (portableDir && norm.startsWith(portableDir.toLowerCase())) return true;
    return false;
  };
  for (let i = argv.length - 1; i >= 1; i--) {
    const a = argv[i];
    if (!a || a.startsWith('-')) continue;
    const abs = isAbsolute(a) ? a : resolve(cwd, a);
    if (underVolatileDir(abs)) continue;
    try {
      if (statSync(abs).isDirectory()) return abs;
    } catch {
      /* not a path — keep scanning */
    }
  }
  return null;
}

// A second launch opens a NEW window (VS Code-style multi-window) instead of
// just focusing the first. If the launch named a folder, bind the new window
// to it; otherwise follow the startup-restore preference. (Runs only in the instance
// that holds the lock; the loser exited synchronously in index.ts after the
// requestSingleInstanceLock call that fired this very event.)
app.on('second-instance', (_event, argv, workingDirectory) => {
  // MUST NOT throw out of here: an uncaught error in this handler would reach
  // process.on('uncaughtException') below, which calls process.exit(1) — that
  // would take down the WHOLE app, including the already-open first window
  // (the "开窗口2 把窗口1 搞坏" symptom). Catch, log, and keep the app alive.
  try {
    const settings = settingsManager.get();
    const root =
      parseProjectRootFromArgv(argv, workingDirectory) ??
      projectRootsForStartup(settings).at(-1) ??
      null;
    logger.info('window', `second-instance: argv=${JSON.stringify(argv)} → root=${root ?? '∅'}`);
    createWindow(root);
    persistOpenRoots(settingsManager);
  } catch (err) {
    logger.error('window', 'second-instance handler failed — first window preserved', err);
  }
});

// SettingsManager is machine-level — one instance shared across all windows.
// ProjectManager + TerminalSessionManager are per-window (see window-context.ts):
// each window binds one project and owns its own watcher + PTY pool.
const settingsManager = new SettingsManager(new JsonStore(settingsFilePath()));
// Machine-local, main-process-only record of remembered project commands.
const commandTrust = new CommandTrustStore(join(appDataDir(), 'command-trust.json'));

/** Build a window's per-window managers, wire its broadcasts, register it. */
function createWindowContext(win: BrowserWindow, initialRoot: string | null): WindowContext {
  const projectManager = new ProjectManager({ appVersion: app.getVersion() });
  const gitManager = new GitManager();
  const terminalSessionManager = new TerminalSessionManager(settingsManager, { windowId: win.id });
  const agentSessionManager = new IrisAgentSessionManager(app.getPath('userData'), projectManager, {
    appVersion: app.getVersion(),
    providerProfileRoot: appDataDir(),
    settingsManager,
    mcpServers: settingsManager.get().experimental.mcpServers,
    resolveProxy: (url) => electronSession.defaultSession.resolveProxy(url),
    summarizeContext: (input) => summarizeIrisAgentHistory({
      agentDir: irisPiAgentDir(),
      providerProfileRoot: appDataDir(),
      model: input.model,
      instruction: input.instruction,
      material: input.material,
      providerProxy: input.providerProxy,
      signal: input.signal,
    }),
  });
  const sessionParticipants: readonly SessionLifecycleParticipant[] = [
    {
      name: 'terminal sessions',
      busyCount: () => terminalSessionManager.busyCount(),
      shutdown: () => terminalSessionManager.shutdown(),
    },
    {
      name: 'iris-agent sessions',
      busyCount: () => agentSessionManager.countOpenSessions(),
      shutdown: () => agentSessionManager.shutdown(),
    },
  ];
  let ctx: WindowContext;
  const unwire = wireBroadcasts(
    settingsManager,
    projectManager,
    gitManager,
    terminalSessionManager,
    agentSessionManager,
    () => ctx.projectScope,
    () => ctx.outputAttachment,
    win,
    commandTrust,
  );
  ctx = {
    win,
    projectManager,
    gitManager,
    terminalSessionManager,
    agentSessionManager,
    sessionParticipants,
    projectRoot: initialRoot,
    projectScope: null,
    projectSwitching: false,
    projectSwitchTail: Promise.resolve(),
    rendererEpoch: 0,
    closing: false,
    outputAttachment: null,
    unwire,
  };
  registerContext(ctx);
  return ctx;
}

// True once the app is quitting (window-all-closed → before-quit). While
// quitting, the per-window 'closed' teardown must NOT rewrite openRoots, or the
// last window to close would clear the restore list. Single-window closes while
// the app keeps running DO update it.
let isQuitting = false;
let quitPreparing = false;
let quitCloseApproved = false;
let updateClosing = false;
let updateCloseApproved = false;
let updateQuitRequested = false;
autoUpdater.on('before-quit-for-update', () => { updateQuitRequested = true; });

const contextCleanupPromises = new Map<number, Promise<void>>();
const pendingContextDisposals = new Set<Promise<void>>();

function sessionParticipantsFor(ctx: WindowContext): readonly SessionLifecycleParticipant[] {
  return ctx.sessionParticipants ?? [
    {
      name: 'terminal sessions',
      busyCount: () => ctx.terminalSessionManager.busyCount(),
      shutdown: () => ctx.terminalSessionManager.shutdown(),
    },
    {
      name: 'iris-agent sessions',
      busyCount: () => ctx.agentSessionManager.countOpenSessions(),
      shutdown: () => ctx.agentSessionManager.shutdown(),
    },
  ];
}

/** Stop every backend owned by a window exactly once. The promise is shared by
 * the close handler, the closed-event disposer and before-quit so no caller can
 * race Electron teardown against PTY process-tree termination. */
function shutdownWindowContext(ctx: WindowContext): Promise<void> {
  const existing = contextCleanupPromises.get(ctx.win.id);
  if (existing) return existing;
  beginWindowShutdown(ctx);
  const cleanup = ctx.projectSwitchTail.catch(() => undefined).then(async () => {
    const participants = sessionParticipantsFor(ctx);
    const results = await Promise.allSettled([
      ...participants.map((participant) => Promise.resolve().then(() => participant.shutdown())),
      Promise.resolve().then(() => ctx.projectManager.close()),
      Promise.resolve().then(() => ctx.gitManager.close()),
    ]);
    const names = [...participants.map((participant) => participant.name), 'project watcher', 'git watcher'];
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        logger.warn(
          'window',
          `cleanup failed id=${ctx.win.id} backend=${names[index]}`,
          result.reason,
        );
      }
    });
  });
  contextCleanupPromises.set(ctx.win.id, cleanup);
  return cleanup;
}

/** Tear down a window's context: detach broadcasts, kill its PTYs, close its
 *  watcher. Each window is independent, so this never touches other windows. */
function disposeWindowContext(id: number): void {
  const ctx = removeContext(id);
  if (!ctx) return;
  logger.info('window', `window closed id=${id} remaining=${allContexts().length}`);
  revokeHtmlPreview(ctx);
  try {
    ctx.unwire();
  } catch {
    /* ignore */
  }
  const cleanup = shutdownWindowContext(ctx);
  pendingContextDisposals.add(cleanup);
  void cleanup.finally(() => {
    pendingContextDisposals.delete(cleanup);
    contextCleanupPromises.delete(id);
  });
  if (!isQuitting) persistOpenRoots(settingsManager);
}

// B3 close-time flush handshake: each window's close handler sends
// APP_FLUSH_BEFORE_QUIT and awaits its resolver; that window's renderer invokes
// APP_FLUSH_DONE once its editor flush settles. Keyed by window id so two
// windows closing at once don't resolve each other's handshake.
const closingWindows = new Set<number>();
const flushResolvers = new Map<number, { requestId: string; resolve: (ok: boolean) => void }>();
registerIpcHandler(CHANNELS.APP_FLUSH_DONE, (event, payload?: { ok?: boolean; requestId?: string }) => {
  const id = BrowserWindow.fromWebContents(event.sender)?.id;
  if (id === undefined) return;
  const pending = flushResolvers.get(id);
  if (pending && pending.requestId === payload?.requestId) pending.resolve(payload.ok === true);
});

async function flushWindow(ctx: WindowContext, freeze = false): Promise<boolean> {
  const win = ctx.win;
  if (win.isDestroyed() || win.webContents.isDestroyed() || flushResolvers.has(win.id)) return false;
  const requestId = randomUUID();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<boolean>((resolve) => {
      flushResolvers.set(win.id, { requestId, resolve });
      timer = setTimeout(() => resolve(false), 11_000);
      if (!sendToWindow(win, EVENTS.APP_FLUSH_BEFORE_QUIT, { requestId, freeze })) resolve(false);
    });
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    flushResolvers.delete(win.id);
  }
}

function resumeQuitRenderers(): void {
  for (const ctx of allContexts()) sendToWindow(ctx.win, EVENTS.APP_RESUME_AFTER_QUIT);
}

function resumeUpdateClose(): void {
  // Once native installation has initiated the committed application exit,
  // backends are being stopped and cannot be resumed by clearing flags.
  if (isQuitting) return;
  updateClosing = false;
  updateCloseApproved = false;
  resumeQuitRenderers();
}

const appUpdater = createAppUpdater(
  (state) => {
    for (const ctx of allContexts()) {
      sendToWindow(ctx.win, EVENTS.APP_UPDATE_CHANGED, state);
    }
  },
  async () => {
    if (updateClosing || quitPreparing || isQuitting || closingWindows.size > 0) return false;
    updateClosing = true;
    const contexts = allContexts();
    const epochs = contexts.map((ctx) => ctx.rendererEpoch);
    const unchanged = (): boolean => allContexts().length === contexts.length && contexts.every((ctx, i) =>
      !ctx.closing && !ctx.projectSwitching && !ctx.win.isDestroyed() && ctx.rendererEpoch === epochs[i]);
    return prepareUpdateClose({
      windows: contexts,
      flush: (ctx) => flushWindow(ctx, true),
      unchanged,
      confirm: () => {
        const live = contexts.reduce((count, ctx) => count + countBusySessions(sessionParticipantsFor(ctx)), 0);
        if (live === 0) return true;
        return dialog.showMessageBoxSync({
          type: 'warning', title: mainT('updates.installTitle'),
          buttons: [mainT('updates.install'), mainT('common.cancel')], defaultId: 1, cancelId: 1,
          message: mainT('updates.installMessage', { count: live }), detail: mainT('updates.quitDetail'),
        }) === 0;
      },
      commit: async () => {
        // The installer can still fail to launch. Preserve all backends until
        // its successful quit reaches before-quit; only save/freeze here.
        persistOpenRoots(settingsManager);
        await Promise.all([settingsManager.flush(), commandTrust.flush()]);
        if (!unchanged()) throw new Error('Window changed while preparing update install');
        updateCloseApproved = true;
      },
      resume: resumeUpdateClose,
    });
  },
  resumeUpdateClose,
);

/**
 * Window icon for dev / Linux. In a packaged build the taskbar & exe icon come
 * from electron-builder (build/icon.ico), and build/ is not bundled into the
 * asar — so this resolves only in dev, where app.getAppPath() is the repo root.
 */
function windowIcon(): string | undefined {
  try {
    const p = resolve(app.getAppPath(), 'build/icon.png');
    statSync(p);
    return p;
  } catch {
    return undefined;
  }
}

function createWindow(initialRoot: string | null): BrowserWindow | null {
  // An incoming second instance must not add an unapproved window while the
  // update transaction is collecting flush acknowledgements.
  if (updateClosing || quitPreparing || isQuitting) return null;
  // A coding tool carries a lot of information — open generously rather than
  // cramming three panes into a small window (round-3 验收反馈). Target a
  // large default but cap to the work area so small screens aren't overflowed.
  const { workAreaSize } = screen.getPrimaryDisplay();
  const width = Math.min(1680, Math.round(workAreaSize.width * 0.92));
  const height = Math.min(1040, Math.round(workAreaSize.height * 0.92));
  const iconPath = windowIcon();

  const win = new BrowserWindow({
    width,
    height,
    minWidth: Math.min(1180, workAreaSize.width),
    minHeight: Math.min(720, workAreaSize.height),
    show: false,
    title: 'Iris',
    ...(iconPath ? { icon: iconPath } : {}),
    ...platformServices.windowChrome.options(iconPath),
    // Native background can be exposed before the page paints or during restore.
    backgroundColor: themeBaseColors(settingsManager.get().appearance.theme).background,
    webPreferences: {
      preload: resolve(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      // sandbox must stay false: electron-vite emits ESM preload (index.mjs)
      // and sandboxed preloads only support CJS (Marina SEC-1 lesson).
      sandbox: false,
      // backgroundThrottling:false — when a window is occluded/minimized/not
      // foreground, Chromium clamps setTimeout to ≥1s and can pause timers/rAF.
      // xterm drains its write buffer (and fires the replay-fence callback) on
      // a setTimeout, so a backgrounded window's first-load replay could stall
      // on the fence until the 5s failsafe fired (持久-2026-06-25). Keep-alive
      // removes replay on switch-backs; this protects the remaining first
      // mount, which can land while another (multi-window) Iris window is
      // foreground.
      backgroundThrottling: false,
    },
  });

  const applyWindowChrome = (): void => {
    if (win.isDestroyed() || process.platform !== 'darwin') return;
    const style = settingsManager.get().appearance.titleBarStyle;
    win.setWindowButtonVisibility(style !== 'windows');
  };
  applyWindowChrome();
  win.on('leave-full-screen', applyWindowChrome);
  win.once('ready-to-show', () => win.show());

  win.webContents.on('preload-error', (_e, preloadPath, error) => {
    logger.error('window', `preload-error: preload="${preloadPath}"`, error);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    logger.error('window', `render-process-gone: ${details.reason}`);
    // A crashed renderer can neither show nor close its sessions — reclaim this
    // window's PTYs now so they don't orphan (Windows ConPTY children don't die
    // with us). destroy() skips the flush/confirm handshake with the dead
    // renderer (which would only hang); 'closed' then runs disposeWindowContext.
    const crashed =
      details.reason === 'crashed' ||
      details.reason === 'oom' ||
      details.reason === 'launch-failed' ||
      details.reason === 'integrity-failure';
    if (crashed && !win.isDestroyed()) win.destroy();
  });

  // Terminal links (WebLinksAddon + OSC 8 hyperlinks) trigger window.open,
  // which Electron intercepts by default and drops — so clicking a URL in the
  // terminal did nothing. Whitelist http/https/mailto → open in the system
  // browser; deny everything else (file://, javascript:, etc. — OSC 8 from an
  // agent could otherwise be coaxed into opening a local file). Marina
  // window-manager.ts:378.
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      void shell.openExternal(externalUrl(url));
    } catch {
      // Deny unsupported or malformed protocols below.
    }
    return { action: 'deny' };
  });

  // A Markdown link without target=_blank can ask Chromium to replace the
  // Iris renderer itself. Renderer-owned navigation handles valid links;
  // deny every unhandled top-level navigation as the final safety boundary.
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  // The HTML document preview is the only subframe Iris embeds.
  guardPreviewNavigation(win.webContents);

  // F12 / Ctrl+Shift+I toggle DevTools. Packed builds ship no application
  // menu, so Chromium never binds the shortcut itself — main must intercept
  // webContents input (Marina lesson; only diagnosis channel in packed mode).
  // Detached window: docked DevTools would squeeze the three-pane layout.
  win.webContents.on('before-input-event', (event, input) => {
    const isToggle =
      input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i');
    if (isToggle && input.type === 'keyDown') {
      if (win.webContents.isDevToolsOpened()) {
        win.webContents.closeDevTools();
      } else {
        win.webContents.openDevTools({ mode: 'detach' });
      }
      event.preventDefault();
    }
  });

  // Per-window managers + broadcasts. The window owns these for its lifetime;
  // 'closed' tears them down (kills this window's PTYs, closes its watcher).
  const ctx = createWindowContext(win, initialRoot);
  wireRendererLifecycle(ctx);
  win.on('unresponsive', () => {
    logger.error(
      'window',
      `unresponsive terminal=${JSON.stringify(ctx.terminalSessionManager.diagnostics())}`,
    );
  });
  win.on('responsive', () => {
    logger.info(
      'window',
      `responsive terminal=${JSON.stringify(ctx.terminalSessionManager.diagnostics())}`,
    );
  });
  win.on('closed', () => disposeWindowContext(win.id));

  // uiZoom: native Chromium zoom (webContents), never CSS zoom — CSS zoom
  // breaks popup positioning math. Re-apply on every load (dev HMR reload
  // resets the factor).
  const applyZoom = (): void => {
    if (win.isDestroyed()) return;
    win.webContents.setZoomFactor(settingsManager.get().appearance.uiZoom);
  };
  win.webContents.on('did-finish-load', applyZoom);
  const onSettingsChanged = ({ changedKeys }: { changedKeys: string[] }): void => {
    if (win.isDestroyed()) return;
    if (changedKeys.includes('appearance.theme')) {
      win.setBackgroundColor(themeBaseColors(settingsManager.get().appearance.theme).background);
    }
    if (changedKeys.includes('appearance.uiZoom')) applyZoom();
    if (changedKeys.includes('appearance.titleBarStyle')) applyWindowChrome();
  };
  settingsManager.on('settingsChanged', onSettingsChanged);
  win.on('closed', () => settingsManager.off('settingsChanged', onSettingsChanged));

  const windowId = win.id;
  let closeEpoch = ctx.rendererEpoch;
  wireWindowClose({
    window: win,
    approved: () => quitCloseApproved,
    blocked: () => updateClosing || quitPreparing,
    flush: () => {
      closeEpoch = ctx.rendererEpoch;
      return flushWindow(ctx, true);
    },
    valid: () => !ctx.closing && !ctx.projectSwitching && ctx.rendererEpoch === closeEpoch,
    confirm: () => {
      if (!settingsManager.get().behavior.confirmOnQuit) return true;
      const live = countBusySessions(sessionParticipantsFor(ctx));
      if (live === 0) return true;
      return dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: [mainT('app.closeWindow'), mainT('common.cancel')],
        defaultId: 1,
        cancelId: 1,
        title: 'Iris',
        message: mainT('app.quitMessage', { count: live }),
        detail: mainT('app.closeWindowDetail'),
      }) === 0;
    },
    shutdown: () => shutdownWindowContext(ctx),
    resume: () => {
      sendToWindow(win, EVENTS.APP_RESUME_AFTER_QUIT);
    },
    pendingChanged: (pending) => {
      if (pending) {
        closingWindows.add(windowId);
        logger.info('window', `close requested id=${windowId} total=${allContexts().length}`);
      }
      else closingWindows.delete(windowId);
    },
    failed: (error) => logger.warn('window', `close failed id=${windowId}`, error),
  });

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    // loadURL instead of loadFile: loadFile + query options misbehave inside
    // packed asar (Marina lesson); plain file URL is the stable path.
    const indexPath = resolve(__dirname, '../renderer/index.html');
    void win.loadURL(pathToFileURL(indexPath).href);
  }

  // Instruction logs (front-cpu debug console) print here. IRIS_DEVTOOLS=always
  // is the escape hatch for diagnosing startup-phase renderer errors in packed
  // builds (Marina's EASYTERM_DEVTOOLS pattern).
  if (isDev || process.env['IRIS_DEVTOOLS'] === 'always') {
    win.webContents.openDevTools({ mode: 'detach' });
  }

  logger.info(
    'window',
    `window opened id=${win.id} root=${initialRoot ?? '∅'} total=${BrowserWindow.getAllWindows().length}`,
  );
  return win;
}

app.whenReady().then(async () => {
  const source = await settingsManager.initialize();
  await commandTrust.load(settingsManager.legacyCommandTrustRoots());
  await initializeMainI18n(settingsManager.get().locale, app.getLocale());
  settingsManager.on('settingsChanged', ({ settings }) => {
    void initializeMainI18n(settings.locale, app.getLocale());
  });
  logger.info('main', `settings loaded from ${source} (${settingsFilePath()})`);

  // The generated hook payload is app-owned and all CLI configs point to its
  // stable machine path. Refresh it before any window can spawn a terminal;
  // otherwise a previous Iris version can silently turn a valid hook into an
  // empty injection. A write failure is surfaced in logs/settings state but
  // must not prevent the application itself from opening.
  try {
    const result = await ensureFocusScriptCurrent();
    logger.info('agent', `focus-context script sync: ${result.action} (${result.path})`);
  } catch (err) {
    logger.error('agent', 'focus-context script auto-sync failed', err);
  }

  // Windows routes toasts by AppUserModelId. Packaged builds use the appId the
  // installer writes onto the Start Menu shortcut; dev runs use the exe path,
  // which Windows accepts for an unregistered desktop app.
  if (process.platform === 'win32') {
    app.setAppUserModelId(app.isPackaged ? 'com.liyue-cheng.iris' : process.execPath);
  }
  const desktopNotifier = new DesktopNotifier({
    settings: () => settingsManager.get().notifications,
    isSupported: () => Notification.isSupported(),
    create: (options) => new Notification(options),
    send: (window, channel, payload) => { sendToWindow(window as BrowserWindow, channel, payload); },
    log: (message, error) => logger.warn('notification', message, error),
  });

  registerIpcHandlers(settingsManager, commandTrust);
  registerIpcHandler(CHANNELS.NOTIFICATION_SHOW, (event, payload: unknown): DesktopNotificationShowResult => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const request = parseNotificationRequest(payload);
    if (!window || !request) return { shown: false, skipped: 'disabled' };
    return desktopNotifier.show(window, request);
  });
  registerIpcHandler(
    CHANNELS.NOTIFICATION_TEST,
    async (event, payload: { title?: unknown; body?: unknown } | undefined): Promise<DesktopNotificationTestResult> => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) return { status: 'failed', error: 'window unavailable' };
      return desktopNotifier.test(window, {
        title: typeof payload?.title === 'string' ? payload.title : 'Iris',
        body: typeof payload?.body === 'string' ? payload.body : '',
      });
    },
  );
  registerIpcHandler(CHANNELS.APP_UPDATE_GET, () => appUpdater.get());
  registerIpcHandler(CHANNELS.APP_UPDATE_CHECK, () => appUpdater.check());
  registerIpcHandler(CHANNELS.APP_UPDATE_DOWNLOAD, () => appUpdater.download());
  registerIpcHandler(CHANNELS.APP_UPDATE_CANCEL_DOWNLOAD, () => appUpdater.cancelDownload());
  registerIpcHandler(CHANNELS.APP_UPDATE_INSTALL, () => appUpdater.install());
  appUpdater.schedule(settingsManager.get().behavior.autoCheckUpdates);
  settingsManager.on('settingsChanged', ({ changedKeys }: { changedKeys: string[] }) => {
    if (changedKeys.includes('behavior.autoCheckUpdates')) appUpdater.schedule(settingsManager.get().behavior.autoCheckUpdates);
  });
  installHtmlDocProtocol(() => {
    const behavior = settingsManager.get().behavior;
    return { scripts: behavior.htmlPreviewScripts, network: behavior.htmlPreviewNetwork };
  });

  // "Open project in a new window" (VS Code-style). Lives here, not in ipc.ts,
  // because it creates a window. Optional root; with none, show the picker.
  registerIpcHandler(
    CHANNELS.WINDOW_OPEN_PROJECT,
    async (event, payload?: { root?: string }): Promise<{ opened: boolean }> => {
      let root = payload?.root ?? null;
      if (!root) {
        const parent = BrowserWindow.fromWebContents(event.sender);
        const r = await (parent
          ? dialog.showOpenDialog(parent, {
              title: mainT('app.openProjectNewWindow'),
              properties: ['openDirectory'],
            })
          : dialog.showOpenDialog({ title: mainT('app.openProjectNewWindow'), properties: ['openDirectory'] }));
        if (r.canceled || r.filePaths.length === 0) return { opened: false };
        root = r.filePaths[0] ?? null;
      }
      if (!root) return { opened: false };
      if (!createWindow(root)) return { opened: false };
      persistOpenRoots(settingsManager);
      return { opened: true };
    },
  );

  // Welcome is the default startup. When explicitly enabled, restore the
  // windows open at last quit (falling back to v1.0's deprecated lastRoot).
  const roots = projectRootsForStartup(settingsManager.get());
  if (roots.length === 0) createWindow(null);
  else for (const root of roots) createWindow(root);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(projectRootsForStartup(settingsManager.get()).at(-1) ?? null);
    }
  });
});

// Pre-warm the registry environment snapshot when the user comes back to Iris
// (typically right after installing a CLI elsewhere), so git and the next
// terminal see the new Path. refresh() never rejects and is throttled.
app.on('browser-window-focus', () => {
  void childEnvironment.refresh();
});

app.on('window-all-closed', () => {
  if (platformServices.windowChrome.shouldQuitWhenLastWindowCloses()) app.quit();
});
app.on('before-quit', (event) => {
  if (updateQuitRequested) {
    updateQuitRequested = false;
    // NsisUpdater may emit an asynchronous launch error after scheduling its
    // setImmediate(app.quit). Do not reinterpret that canceled install as a
    // fresh user request to quit every window.
    if (!updateCloseApproved) { event.preventDefault(); return; }
  }
  if (quitCloseApproved) return;
  if (updateClosing) {
    event.preventDefault();
    if (!updateCloseApproved || quitPreparing) return;
    quitPreparing = true;
    isQuitting = true;
    // Saving, confirmation and settings persistence completed before launching
    // the installer. Native installation now owns the quit; finish all window
    // cleanup before letting Electron tear down the process.
    void Promise.all([
      ...allContexts().map((ctx) => shutdownWindowContext(ctx)),
      ...pendingContextDisposals,
    ]).then(() => {
      quitCloseApproved = true;
      app.quit();
    }).catch((err) => logger.warn('main', 'update quit cleanup failed', err));
    return;
  }
  event.preventDefault();
  if (quitPreparing || closingWindows.size > 0) return;
  quitPreparing = true;
  const contexts = allContexts();
  logger.info('main', `application quit requested windows=${contexts.length}`);
  const epochs = contexts.map((ctx) => ctx.rendererEpoch);
  const unchanged = (): boolean => allContexts().length === contexts.length && contexts.every((ctx, i) =>
    !ctx.closing && !ctx.projectSwitching && !ctx.win.isDestroyed() && ctx.rendererEpoch === epochs[i]);
  // app.quit() fires before-quit BEFORE the window close handlers. Never mark
  // contexts closing or stop their backends until every renderer has saved and
  // the user has accepted: closing contexts reject the very doc.save IPC needed
  // by the flush handshake, and killing sessions cannot be undone by Cancel.
  void prepareUpdateClose({
    windows: contexts,
    flush: (ctx) => flushWindow(ctx, true),
    unchanged,
    confirm: () => {
      if (!settingsManager.get().behavior.confirmOnQuit) return true;
      const live = contexts.reduce((count, ctx) => count + countBusySessions(sessionParticipantsFor(ctx)), 0);
      if (live === 0) return true;
      return dialog.showMessageBoxSync({
        type: 'warning', title: 'Iris',
        buttons: [mainT('app.quit'), mainT('common.cancel')], defaultId: 1, cancelId: 1,
        message: mainT('app.quitMessage', { count: live }), detail: mainT('app.quitDetail'),
      }) === 0;
    },
    commit: async () => {
      persistOpenRoots(settingsManager);
      await Promise.all([settingsManager.flush(), commandTrust.flush()]);
      if (!unchanged()) throw new Error('Window changed while preparing application quit');
      isQuitting = true;
      await Promise.all(contexts.map((ctx) => shutdownWindowContext(ctx)));
      await Promise.all([...pendingContextDisposals]);
      quitCloseApproved = true;
    },
    resume: () => {
      quitPreparing = false;
      isQuitting = false;
      resumeQuitRenderers();
    },
  }).then((approved) => {
    if (approved) app.quit();
  }).catch((err) => logger.warn('main', 'application quit canceled', err));
});

// Crash safety. node-pty children (on Windows: the ConPTY conhost + the agent
// CLI) do NOT die with the main process — an abnormal exit orphans them (the
// "后端进程没结束，任务管理器全杀才恢复" symptom). before-quit covers the
// graceful path; these cover the crashes: kill every PTY before the process
// goes down.
let crashCleanupStarted = false;
process.on('uncaughtException', (err) => {
  if (crashCleanupStarted) return;
  crashCleanupStarted = true;
  try {
    logger.error('main', 'uncaughtException — killing all sessions before exit', err);
  } catch {
    // A broken stdout/stderr can be the original exception. Cleanup must still
    // run even when reporting that exception writes to the same broken pipe.
  }
  const hardExit = setTimeout(() => process.exit(1), PROCESS_CRASH_CLEANUP_TIMEOUT_MS);
  void Promise.allSettled(allContexts().map((ctx) => shutdownWindowContext(ctx))).finally(() => {
    clearTimeout(hardExit);
    process.exit(1);
  });
});
process.on('unhandledRejection', (reason) => {
  logger.error(
    'main',
    `unhandledRejection: ${describeError(reason, true)}`,
  );
  for (const ctx of allContexts()) {
    if (ctx.win.isDestroyed()) continue;
    const requestId = `unhandled-${randomUUID()}`;
    sendToWindow(ctx.win, EVENTS.SERVICE_HEALTH_CHANGED, {
      domain: 'system',
      state: 'degraded',
      projectScope: ctx.projectScope,
      error: serializeIpcError(
        'service:system',
        reason,
        { requestId },
        randomUUID(),
      ),
    } satisfies ServiceHealthChangedEvent);
  }
});
app.on('child-process-gone', (_e, details) => {
  logger.error('main', `child-process-gone: type=${details.type} reason=${details.reason}`);
});
