import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { CHANNELS, EVENTS } from '@shared/protocol';

const state = vi.hoisted(() => ({
  app: null as any,
  windows: [] as any[],
  settings: null as any,
  handlers: new Map<string, (...args: any[]) => any>(),
  confirm: vi.fn(() => 0),
  prepareInstall: null as null | (() => Promise<boolean>),
  installError: null as null | (() => void),
  nativeUpdater: null as any,
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class BrowserWindow extends EventEmitter {
    id = state.windows.length + 1;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => this.destroyed,
      send: vi.fn(), setWindowOpenHandler: vi.fn(), setZoomFactor: vi.fn(),
      openDevTools: vi.fn(), mainFrame: { detached: false },
    });
    constructor() { super(); state.windows.push(this); }
    static getAllWindows() { return state.windows.filter((window) => !window.destroyed); }
    static fromWebContents(sender: unknown) { return state.windows.find((window) => window.webContents === sender); }
    isDestroyed() { return this.destroyed; }
    loadURL = vi.fn(async () => {});
    show = vi.fn();
    setBackgroundColor = vi.fn();
    setWindowButtonVisibility = vi.fn();
    close() {
      const event = { preventDefault: vi.fn() };
      this.emit('close', event);
      if (!event.preventDefault.mock.calls.length) this.destroy();
    }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false, getVersion: () => '0.0.0-test', getPath: () => process.cwd(),
    getAppPath: () => process.cwd(), getLocale: () => 'en', whenReady: async () => {},
    setAppUserModelId: vi.fn(),
    quit: vi.fn(() => {
      const event = { preventDefault: vi.fn() };
      app.emit('before-quit', event);
      if (!event.preventDefault.mock.calls.length) BrowserWindow.getAllWindows().forEach((window) => window.close());
    }),
  });
  state.app = app;
  state.nativeUpdater = new EventEmitter();
  return {
    app, autoUpdater: state.nativeUpdater, BrowserWindow, dialog: { showMessageBoxSync: state.confirm }, shell: {},
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
    session: { defaultSession: {} },
    Notification: Object.assign(vi.fn(), { isSupported: () => false }),
  };
});
vi.mock('./settings-manager', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    SettingsManager: class extends EventEmitter {
      constructor() { super(); state.settings = this; }
      initialize = vi.fn(async () => 'test');
      get = () => ({
        appearance: { theme: 'rose-pine', uiZoom: 1 },
        behavior: { confirmOnQuit: true, autoCheckUpdates: false }, experimental: {},
      });
      update = vi.fn();
      flush = vi.fn(async () => {});
      legacyCommandTrustRoots = () => [];
    },
    settingsFilePath: () => '', appDataDir: () => '',
    projectRootsForStartup: () => ['project-a', 'project-b'],
  };
});
vi.mock('./persistence', () => ({ JsonStore: class {} }));
// Startup must never read or write a real authorization file from a test.
vi.mock('./command-trust', () => ({ CommandTrustStore: class {
  load = async () => {};
  flush = async () => {};
} }));
vi.mock('./project-manager', () => ({ ProjectManager: class { close = vi.fn(async () => {}); } }));
vi.mock('./git-manager', () => ({ GitManager: class { close = vi.fn(async () => {}); } }));
vi.mock('./terminal-session-manager', () => ({ TerminalSessionManager: class {
  busyCount = () => 1;
  shutdown = vi.fn(async () => {});
  detachAllOutputs = vi.fn();
} }));
vi.mock('./agent/session-manager', () => ({ IrisAgentSessionManager: class {
  countOpenSessions = () => 0;
  shutdown = vi.fn(async () => {});
  detachAllTerminalOutputs = vi.fn();
} }));
vi.mock('./agent/pi-adapter', () => ({ irisPiAgentDir: () => '', summarizeIrisAgentHistory: vi.fn() }));
vi.mock('./agent-injection', () => ({ ensureFocusScriptCurrent: async () => ({ action: 'unchanged', path: '' }) }));
vi.mock('./ipc', () => ({
  registerIpcHandler: (channel: string, handler: (...args: any[]) => any) => state.handlers.set(channel, handler),
  registerIpcHandlers: vi.fn(), wireBroadcasts: () => vi.fn(),
}));
vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./i18n', () => ({ initializeMainI18n: async () => {}, mainT: (key: string) => key }));
vi.mock('./app-updater', () => ({ createAppUpdater: (_publish: unknown, prepare: () => Promise<boolean>, onError: () => void) => {
  state.prepareInstall = prepare;
  state.installError = onError;
  return { schedule: vi.fn(), get: vi.fn(), check: vi.fn(), download: vi.fn(), cancelDownload: vi.fn(), install: prepare };
} }));
vi.mock('./platform', () => ({ createPlatformServices: () => ({
  windowChrome: { options: () => ({}), shouldQuitWhenLastWindowCloses: () => true },
}) }));
vi.mock('./platform/child-env', () => ({ childEnvironment: { refresh: async () => {} } }));
vi.mock('./html-doc-protocol', () => ({
  guardPreviewNavigation: vi.fn(), installHtmlDocProtocol: vi.fn(), revokeHtmlPreview: vi.fn(),
}));

let registry: typeof import('./window-context');
let originalExceptionListeners: ((...args: any[]) => void)[];
let originalRejectionListeners: ((...args: any[]) => void)[];

beforeEach(async () => {
  vi.resetModules();
  state.app?.removeAllListeners();
  state.app?.quit.mockClear();
  state.nativeUpdater?.removeAllListeners();
  state.windows = [];
  state.handlers.clear();
  state.confirm.mockReset().mockReturnValue(0);
  originalExceptionListeners = process.listeners('uncaughtException');
  originalRejectionListeners = process.listeners('unhandledRejection');
  // App-main owns process crash listeners. The harness removes only its newly
  // registered listeners after each test, preserving Vitest's own handlers.
  await import('./app-main');
  registry = await import('./window-context');
  await vi.waitFor(() => expect(state.windows).toHaveLength(2));
});
afterEach(() => {
  vi.useRealTimers();
  for (const listener of process.listeners('uncaughtException')) {
    if (!originalExceptionListeners.includes(listener)) process.off('uncaughtException', listener);
  }
  for (const listener of process.listeners('unhandledRejection')) {
    if (!originalRejectionListeners.includes(listener)) process.off('unhandledRejection', listener);
  }
});

function flushRequest(window: any): { requestId: string; freeze: boolean } {
  const call = window.webContents.send.mock.calls.findLast((entry: any[]) => entry[0] === EVENTS.APP_FLUSH_BEFORE_QUIT);
  expect(call).toBeDefined();
  return call[1];
}
function acknowledge(window: any, ok: boolean, requestId = flushRequest(window).requestId) {
  state.handlers.get(CHANNELS.APP_FLUSH_DONE)!({ sender: window.webContents }, { requestId, ok });
}
function expectBackendsAlive() {
  expect(registry.allContexts()).toHaveLength(2);
  for (const ctx of registry.allContexts()) {
    expect(ctx.closing).toBe(false);
    expect(ctx.terminalSessionManager.shutdown).not.toHaveBeenCalled();
    expect(ctx.agentSessionManager.shutdown).not.toHaveBeenCalled();
    expect(ctx.projectManager.close).not.toHaveBeenCalled();
  }
}

it('does not turn an unprintable rejection into a process-wide fatal exception', () => {
  const handler = process.listeners('unhandledRejection').find((listener) => !originalRejectionListeners.includes(listener))!;
  const malformedError = Object.defineProperty(new Error('failed'), 'stack', {
    get: () => { throw new Error('broken stack getter'); },
  });
  for (const reason of [Object.create(null), malformedError]) {
    expect(() => handler(reason, Promise.resolve())).not.toThrow();
  }
  expectBackendsAlive();
  expect(state.app.quit).not.toHaveBeenCalled();
  for (const window of state.windows) {
    expect(window.webContents.send).toHaveBeenCalledWith(EVENTS.SERVICE_HEALTH_CHANGED,
      expect.objectContaining({ state: 'degraded' }));
  }
});

it('keeps every backend and document IPC usable until all windows approve saving', async () => {
  state.app.quit();
  const [a, b] = state.windows;
  expect(flushRequest(a).freeze).toBe(true);
  expect(flushRequest(b).freeze).toBe(true);
  expectBackendsAlive();
  expect(() => registry.requireContext({ sender: a.webContents, senderFrame: a.webContents.mainFrame } as IpcMainInvokeEvent)).not.toThrow();
  acknowledge(a, true);
  acknowledge(b, false);
  await vi.waitFor(() => expect(a.webContents.send).toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined));
  expectBackendsAlive();
  expect(state.confirm).not.toHaveBeenCalled();
  expect(state.app.quit).toHaveBeenCalledOnce();
});

it('cancels global quit without stopping sessions and permits a fresh successful retry', async () => {
  const contexts = registry.allContexts();
  state.confirm.mockReturnValueOnce(1);
  state.app.quit();
  const firstIds = state.windows.map(flushRequest).map((request) => request.requestId);
  state.windows.forEach((window) => acknowledge(window, true));
  await vi.waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
  expectBackendsAlive();
  state.app.quit();
  expect(state.windows.map(flushRequest).map((request) => request.requestId)).not.toEqual(firstIds);
  state.windows.forEach((window) => acknowledge(window, true));
  await vi.waitFor(() => expect(state.windows.every((window) => window.destroyed)).toBe(true));
  expect(state.app.quit).toHaveBeenCalledTimes(3);
  for (const ctx of contexts) {
    expect(ctx.terminalSessionManager.shutdown).toHaveBeenCalledOnce();
    expect(ctx.agentSessionManager.shutdown).toHaveBeenCalledOnce();
    expect(ctx.projectManager.close).toHaveBeenCalledOnce();
  }
});

it('coalesces repeated quit attempts and refuses new windows while preparing', async () => {
  state.app.quit();
  state.app.quit();
  state.app.emit('second-instance', {}, [], process.cwd());
  expect(state.windows).toHaveLength(2);
  for (const window of state.windows) {
    expect(window.webContents.send.mock.calls.filter((call: any[]) => call[0] === EVENTS.APP_FLUSH_BEFORE_QUIT)).toHaveLength(1);
    acknowledge(window, false);
  }
  await vi.waitFor(() => expect(state.windows[0].webContents.send).toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined));
  state.app.emit('second-instance', {}, [], process.cwd());
  expect(state.windows).toHaveLength(3);
});

it('does not start global quit or update while an individual window is closing', async () => {
  const [a, b] = state.windows;
  a.close();
  state.app.quit();
  expect(await state.prepareInstall!()).toBe(false);
  expect(b.webContents.send).not.toHaveBeenCalled();
  acknowledge(a, false);
  await vi.waitFor(() => expect(a.webContents.send).toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined));
  expectBackendsAlive();
});

it('rejects stale or cross-window acknowledgements', async () => {
  state.app.quit();
  const [a, b] = state.windows;
  acknowledge(a, true, flushRequest(b).requestId);
  acknowledge(b, true, 'stale-request');
  await Promise.resolve();
  expectBackendsAlive();
  expect(state.confirm).not.toHaveBeenCalled();
  acknowledge(a, false);
  acknowledge(b, false);
  await vi.waitFor(() => expect(a.webContents.send).toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined));
});

it('cancels if a renderer reloads while settings persistence is pending', async () => {
  let finish!: () => void;
  state.settings.flush.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  state.app.quit();
  state.windows.forEach((window) => acknowledge(window, true));
  await vi.waitFor(() => expect(state.settings.flush).toHaveBeenCalledOnce());
  state.windows[0].webContents.emit('did-navigate');
  finish();
  await vi.waitFor(() => expect(state.windows[1].webContents.send).toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined));
  expectBackendsAlive();
  expect(state.app.quit).toHaveBeenCalledOnce();
});

it('cancels a global quit when a renderer never acknowledges its save request', async () => {
  vi.useFakeTimers();
  state.app.quit();
  const [a, b] = state.windows;
  acknowledge(a, true);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(a.webContents.send).toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined);
  expect(b.webContents.send).toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined);
  expectBackendsAlive();
  expect(state.confirm).not.toHaveBeenCalled();
  expect(state.app.quit).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('closes one window without quitting or stopping the other, then quits after the last closes', async () => {
  const [a, b] = state.windows;
  const [contextA, contextB] = registry.allContexts();
  a.close();
  acknowledge(a, true);
  await vi.waitFor(() => expect(a.destroyed).toBe(true));
  expect(b.destroyed).toBe(false);
  expect(contextA!.terminalSessionManager.shutdown).toHaveBeenCalledOnce();
  expect(contextB!.terminalSessionManager.shutdown).not.toHaveBeenCalled();
  expect(state.app.quit).not.toHaveBeenCalled();
  b.close();
  acknowledge(b, true);
  await vi.waitFor(() => expect(b.destroyed).toBe(true));
  state.app.emit('window-all-closed');
  await vi.waitFor(() => expect(state.app.quit).toHaveBeenCalledTimes(2));
  expect(registry.allContexts()).toEqual([]);
  expect(contextB!.terminalSessionManager.shutdown).toHaveBeenCalledOnce();
});

it('keeps all sessions alive when persisting quit settings fails', async () => {
  state.settings.flush.mockRejectedValueOnce(new Error('disk unavailable'));
  state.app.quit();
  state.windows.forEach((window) => acknowledge(window, true));
  await vi.waitFor(() => expect(state.windows[0].webContents.send).toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined));
  expectBackendsAlive();
  expect(state.app.quit).toHaveBeenCalledOnce();
});

it('preserves backends on installer launch failure and permits an ordinary window close afterward', async () => {
  const prepare = state.prepareInstall!();
  state.windows.forEach((window) => acknowledge(window, true));
  expect(await prepare).toBe(true);
  expectBackendsAlive();
  const [a, b] = state.windows;
  a.close();
  expect(a.destroyed).toBe(false);
  expectBackendsAlive();
  state.installError!();
  expectBackendsAlive();
  a.close();
  acknowledge(a, true);
  await vi.waitFor(() => expect(a.destroyed).toBe(true));
  expect(b.destroyed).toBe(false);
  expect(state.app.quit).not.toHaveBeenCalled();
});

it('ignores the already-scheduled native quit after an installer launch error', async () => {
  const prepare = state.prepareInstall!();
  state.windows.forEach((window) => acknowledge(window, true));
  expect(await prepare).toBe(true);
  state.installError!();
  state.nativeUpdater.emit('before-quit-for-update');
  state.app.quit();
  await Promise.resolve();
  expectBackendsAlive();
  expect(state.confirm).toHaveBeenCalledOnce();
  for (const window of state.windows) {
    expect(window.webContents.send.mock.calls.filter((call: any[]) => call[0] === EVENTS.APP_FLUSH_BEFORE_QUIT)).toHaveLength(1);
  }
  // The canceled native request is consumed; a later user quit works normally.
  state.app.quit();
  state.windows.forEach((window) => acknowledge(window, false));
  await vi.waitFor(() => expect(state.windows[0].webContents.send.mock.calls.filter(
    (call: any[]) => call[0] === EVENTS.APP_RESUME_AFTER_QUIT,
  )).toHaveLength(2));
  expectBackendsAlive();
});

it('waits for update shutdown before closing windows and never resumes after cleanup starts', async () => {
  const contexts = registry.allContexts();
  let finish!: () => void;
  vi.mocked(contexts[0]!.terminalSessionManager.shutdown).mockImplementationOnce(
    () => new Promise<void>((resolve) => { finish = resolve; }),
  );
  const prepare = state.prepareInstall!();
  state.windows.forEach((window) => acknowledge(window, true));
  expect(await prepare).toBe(true);
  expectBackendsAlive();
  expect(state.settings.flush).toHaveBeenCalledOnce();
  state.nativeUpdater.emit('before-quit-for-update');
  state.app.quit();
  await vi.waitFor(() => expect(contexts[0]!.terminalSessionManager.shutdown).toHaveBeenCalledOnce());
  expect(state.windows.every((window) => !window.destroyed)).toBe(true);
  state.installError!();
  for (const window of state.windows) {
    expect(window.webContents.send).not.toHaveBeenCalledWith(EVENTS.APP_RESUME_AFTER_QUIT, undefined);
  }
  finish();
  await vi.waitFor(() => expect(state.windows.every((window) => window.destroyed)).toBe(true));
  expect(state.app.quit).toHaveBeenCalledTimes(2);
  expect(state.confirm).toHaveBeenCalledOnce();
  for (const ctx of contexts) {
    expect(ctx.terminalSessionManager.shutdown).toHaveBeenCalledOnce();
    expect(ctx.agentSessionManager.shutdown).toHaveBeenCalledOnce();
  }
  expect(state.settings.update).toHaveBeenLastCalledWith({
    project: { openRoots: ['project-a', 'project-b'], lastRoot: 'project-b' },
  });
});
