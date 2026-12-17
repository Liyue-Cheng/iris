import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import type { IpcMainInvokeEvent } from 'electron';
import type { SettingsManager } from './settings-manager';
import type { ProjectSettingsSnapshot } from '@shared/types';
import { CHANNELS, EVENTS } from '@shared/protocol';
import { EventEmitter } from 'node:events';

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, payload: unknown) => Promise<any>>(),
  window: null as unknown,
}));
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { fromWebContents: () => electron.window, getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, handler: any) => electron.handlers.set(channel, handler) },
  clipboard: {}, dialog: {}, shell: {},
}));
vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('./agent/pi-adapter', () => ({}));

import { registerIpcHandlers, wireBroadcasts } from './ipc';
import { childEnvironment } from './platform/child-env';
import * as systemTerminal from './platform/system-terminal';
import { registerContext, removeContext, type WindowContext } from './window-context';
import { wireRendererLifecycle, beginWindowShutdown } from './window-lifecycle';
import { TerminalSessionManager } from './terminal-session-manager';
import { logger } from './logger';
import { CommandTrustStore, commandDigest } from './command-trust';

const scope = { root: process.cwd(), generation: 1 };
const devAction = { id: 'dev', command: 'npm run dev', description: 'Start', icon: 'play',
  terminal: 'iris', onRepeat: 'restart' } as const;
const echoAction = { id: 'echo', description: 'Run', command: 'echo hello', terminal: 'iris' } as const;
const snapshot = {
  revision: 'revision', error: null, diagnostics: [], exists: true,
  settings: { toolbar: { actions: [echoAction] } },
} as unknown as ProjectSettingsSnapshot;
const echo = { expectedScope: scope, actionIndex: 0, actionId: 'echo', digest: commandDigest(echoAction), cols: 80, rows: 24 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function harness() {
  let onData = (_data: string): void => undefined;
  let onExit = (_event: { exitCode: number }): void => undefined;
  const pty = {
    pid: 42, write: vi.fn(), resize: vi.fn(), pause: vi.fn(), resume: vi.fn(),
    onData: (listener: typeof onData) => { onData = listener; return { dispose() {} }; },
    onExit: (listener: typeof onExit) => { onExit = listener; return { dispose() {} }; },
    kill: vi.fn(() => onExit({ exitCode: 0 })),
  } as unknown as IPty;
  const settings = {
    get: () => ({
      agents: [{ id: 'shell', label: 'Shell', command: '' }],
      appearance: { theme: 'rose-pine' }, advanced: { activeIdleThresholdSeconds: 2 },
    }),
  } as unknown as SettingsManager;
  const spawn = vi.fn(() => pty);
  const manager = new TerminalSessionManager(settings, {
    spawnFn: spawn, processTreeKillFn: null, ptyExitWaitMs: 0,
  });
  const mainFrame = { detached: false };
  const sender = Object.assign(new EventEmitter(), { mainFrame, isDestroyed: () => false, send: vi.fn() });
  const win = Object.assign(new EventEmitter(), { id: 876, webContents: sender, isDestroyed: () => false });
  electron.window = win;
  const projectSettings = vi.fn(async () => snapshot);
  const detachAgentOutputs = vi.fn();
  const ctx = {
    win, terminalSessionManager: manager,
    agentSessionManager: { detachAllTerminalOutputs: detachAgentOutputs, documentSessions: vi.fn(async () => []) },
    projectManager: { getRoot: () => scope.root, projectSettings },
    gitManager: {}, projectRoot: scope.root, projectScope: scope,
    projectSwitchTail: Promise.resolve(), projectSwitching: false,
    rendererEpoch: 0, closing: false,
    outputAttachment: null, unwire() {},
  } as unknown as WindowContext;
  registerContext(ctx);
  wireRendererLifecycle(ctx);
  const trust = new CommandTrustStore(null);
  registerIpcHandlers(settings, trust);
  const event = (): IpcMainInvokeEvent => ({ sender, senderFrame: mainFrame }) as unknown as IpcMainInvokeEvent;
  const invoke = (channel: string, payload: unknown, from = event()) => electron.handlers.get(channel)!(from, payload);
  const session = () => manager.createSession({
    docPath: null, agentId: 'shell', projectRoot: scope.root, projectGeneration: 1, cols: 80, rows: 24,
  });
  return {
    ctx, manager, pty, spawn, session, trust, invoke, event, projectSettings, detachAgentOutputs, send: sender.send,
    emitData: (data: string) => onData(data),
    commit: () => sender.emit('did-navigate', {}, 'file:///iris.html', -1, ''),
    emitNavigation: (name: string, ...args: unknown[]) => sender.emit(name, ...args),
  };
}

let active: ReturnType<typeof harness>;
beforeEach(async () => {
  active = harness();
  // Most tests exercise launch mechanics; start with both commands remembered.
  await active.trust.remember(scope.root, commandDigest(echoAction), 0);
  await active.trust.remember(scope.root, commandDigest(devAction), 0);
});
afterEach(async () => {
  removeContext(active.ctx.win.id);
  await active.manager.shutdown();
  vi.restoreAllMocks();
});

describe('renderer document and terminal ownership', () => {
  it('continues shutdown and retires both outputs when one manager throws synchronously', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(active.manager, 'detachAllOutputs').mockImplementation(() => {
      throw new Error('backend already disposed');
    });
    expect(() => beginWindowShutdown(active.ctx)).not.toThrow();
    expect(active.ctx.closing).toBe(true);
    expect(active.ctx.rendererEpoch).toBe(1);
    expect(active.ctx.outputAttachment).toBeNull();
    expect(active.detachAgentOutputs).toHaveBeenCalledOnce();
  });

  it('contains an agent output-detach failure in the navigation callback', () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const detach = vi.spyOn(active.manager, 'detachAllOutputs');
    active.detachAgentOutputs.mockImplementation(() => { throw new Error('agent already disposed'); });
    expect(() => active.commit()).not.toThrow();
    expect(detach).toHaveBeenCalledOnce();
    expect(active.ctx.rendererEpoch).toBe(1);
  });

  it('never closes newly linked sessions, including after an empty confirmation', async () => {
    const request = { expectedScope: scope, documentPaths: ['issue.md'] };
    const preview = await active.invoke(CHANNELS.DOCUMENT_SESSIONS_LIST, request);
    expect(preview).toMatchObject({ ok: true, value: [] });
    const session = active.session();
    active.manager.reanchor(session.id, 'issue.md');
    const close = await active.invoke(CHANNELS.DOCUMENT_SESSIONS_CLOSE, { ...request, confirmed: preview.value });
    expect(close).toMatchObject({ ok: false, error: { code: 'LinkedSessionsChanged' } });
    expect(active.pty.kill).not.toHaveBeenCalled();
    expect(active.manager.get(session.id)?.state).toBe('idle');
  });

  it.each([
    ['SessionProjectMismatch', { projectRoot: 'other' }],
    ['SessionGenerationMismatch', { projectGeneration: 2 }],
  ] as const)('distinguishes %s from a missing session', async (code, difference) => {
    const session = active.session();
    vi.spyOn(active.manager, 'get').mockReturnValueOnce({ ...session, ...difference });
    expect(await active.invoke(CHANNELS.SESSION_INPUT, {
      expectedScope: scope, sessionId: session.id, data: 'YQ==',
    })).toMatchObject({ ok: false, error: { code, details: { sessionId: session.id, activeScope: scope } } });
    expect(active.pty.write).not.toHaveBeenCalled();
  });

  it('rechecks anchors and only destroys a confirmed session in its original document', async () => {
    const request = { expectedScope: scope, documentPaths: ['issue.md'] };
    const session = active.session();
    active.manager.reanchor(session.id, 'issue.md');
    const preview = await active.invoke(CHANNELS.DOCUMENT_SESSIONS_LIST, request);
    const close = () => active.invoke(CHANNELS.DOCUMENT_SESSIONS_CLOSE, { ...request, confirmed: preview.value });
    active.manager.reanchor(session.id, 'other.md');
    expect(await close()).toMatchObject({ ok: true, value: [] });
    expect(active.pty.kill).not.toHaveBeenCalled();
    active.manager.reanchor(session.id, 'issue.md');
    expect(await close()).toMatchObject({ ok: true, value: [{ id: session.id }] });
    expect(active.pty.kill).toHaveBeenCalledOnce();
    expect(await active.invoke(CHANNELS.SESSION_INPUT, {
      expectedScope: scope, sessionId: session.id, data: 'YQ==',
    })).toMatchObject({ ok: false, error: {
      code: 'SessionNotFound', details: { windowId: 876, sessionId: session.id, sessionScope: null,
        lastClosure: { reason: 'document-status', scope },
      },
    } });
  });

  it('rejects requests from detached or non-main frames before creating a PTY', async () => {
    for (const detached of [true, false]) {
      const from = { ...active.event(), senderFrame: { detached } } as unknown as IpcMainInvokeEvent;
      expect(await active.invoke(CHANNELS.SESSION_OPEN, {
        expectedScope: scope, docPath: null, agentId: 'shell', cols: 80, rows: 24,
      }, from)).toMatchObject({ ok: false, error: { code: 'RendererDocumentInactive', domain: 'ipc' } });
    }
    expect(active.spawn).not.toHaveBeenCalled();
  });

  it('rejects both creation paths while shutdown is pending and after it completes', async () => {
    const { manager, session, spawn, pty } = active;
    session();
    const shutdown = manager.shutdown();
    expect(() => session()).toThrow('ManagerClosing');
    expect(() => manager.createCommandSession({
      actionIndex: 0, actionId: 'late', description: 'Late', command: 'echo late',
      projectRoot: scope.root, projectGeneration: 1, cols: 80, rows: 24,
    })).toThrow('ManagerClosing');
    await shutdown;
    await manager.shutdown();
    expect(() => session()).toThrow('ManagerClosing');
    expect(spawn).toHaveBeenCalledOnce();
    expect(pty.kill).toHaveBeenCalledOnce();
    expect(manager.list()).toEqual([]);
  });

  it('reload releases real renderer backpressure, retains the mirror, and rejects old attachments', async () => {
    const { ctx, manager, pty, session, invoke, event, emitData, detachAgentOutputs } = active;
    const terminal = session();
    const attachment = { expectedScope: scope, sessionId: terminal.id, attachmentId: 'old' };
    const oldEvent = event();
    expect(await invoke(CHANNELS.SESSION_OUTPUT_ATTACH, attachment, oldEvent)).toMatchObject({ ok: true });
    emitData('x'.repeat(400 * 1024));
    await vi.waitFor(() => {
      expect(manager.diagnostics()[0]).toMatchObject({
        mirror: { pendingBytes: 0 },
        flow: { paused: true, blockers: ['renderer'] },
      });
    });

    active.commit();
    expect(ctx.outputAttachment).toBeNull();
    expect(detachAgentOutputs).toHaveBeenCalledOnce();
    expect(manager.diagnostics()[0]).toMatchObject({
      output: { inFlightBytes: 0, deliveryEnabled: false }, flow: { paused: false, blockers: [] },
    });
    expect(pty.resume).toHaveBeenCalled();
    expect(manager.list()).toHaveLength(1);
    // Even if Chromium reuses the same main frame, pre-navigation requests expire.
    Object.defineProperty(oldEvent, 'senderFrame', {
      get: () => { throw new Error('Electron senderFrame getter accessed after navigation'); },
    });
    expect(await invoke(CHANNELS.SESSION_OUTPUT_ATTACH, attachment, oldEvent)).toMatchObject({
      ok: false, error: { code: 'RendererDocumentInactive', details: { reason: 'document-replaced' } },
    });
    expect(await invoke(CHANNELS.SESSION_OUTPUT_ATTACH, { ...attachment, attachmentId: 'new' })).toMatchObject({ ok: true });
    const replay = await manager.prepareReplay(terminal.id, 80, 24);
    expect(Buffer.from(replay!.data, 'base64').toString('utf8')).toContain('xxx');
  });

  it.each(['closing', 'reload', 'scope'] as const)('rejects a delayed toolbar launch after %s', async (change) => {
    const { ctx, invoke, projectSettings, spawn } = active;
    const pendingSettings = deferred<ProjectSettingsSnapshot>();
    projectSettings.mockReturnValueOnce(pendingSettings.promise);
    const launch = invoke(CHANNELS.PROJECT_COMMAND_RUN, echo);
    expect(projectSettings).toHaveBeenCalledOnce();
    if (change === 'closing') beginWindowShutdown(ctx);
    if (change === 'reload') active.commit();
    if (change === 'scope') ctx.projectScope = { ...scope, generation: 2 };
    pendingSettings.resolve(snapshot);
    expect(await launch).toMatchObject({ ok: false });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('continues to allow a current toolbar launch', async () => {
    expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, echo)).toMatchObject({ ok: true, value: { kind: 'iris' } });
    expect(active.spawn).toHaveBeenCalledOnce();
  });

  const devSettings = { ...snapshot, settings: { ...snapshot.settings, toolbar: { actions: [devAction] } } };
  const runDev = (previousSessionId: string | null) => active.invoke(CHANNELS.PROJECT_COMMAND_RUN, {
    expectedScope: scope, actionIndex: 0, actionId: 'dev', previousSessionId,
    digest: commandDigest(devAction), cols: 80, rows: 24,
  });

  it('coalesces concurrent requests and will not stop a newer run using a stale session id', async () => {
    active.projectSettings.mockResolvedValue(devSettings);
    const first = (await runDev(null)).value.session;
    const [left, right] = await Promise.all([runDev(first.id), runDev(first.id)]);
    expect(left.ok).toBe(true);
    expect(right.value.session.id).toBe(left.value.session.id);
    expect(active.spawn).toHaveBeenCalledTimes(2);
    expect(active.pty.kill).toHaveBeenCalledOnce();
    expect(await runDev(first.id)).toMatchObject({ ok: false });
    expect(active.pty.kill).toHaveBeenCalledOnce();
  });

  it.each(['before stop', 'after stop'])('rechecks settings %s during replacement', async phase => {
    active.projectSettings.mockResolvedValue(devSettings);
    const first = (await runDev(null)).value.session;
    const changed = { ...devSettings, settings: { toolbar: { actions: [{ ...devAction, command: 'npm run build' }] } } } as unknown as ProjectSettingsSnapshot;
    active.projectSettings.mockResolvedValueOnce(devSettings).mockResolvedValueOnce(devSettings);
    if (phase === 'after stop') active.projectSettings.mockResolvedValueOnce(devSettings);
    active.projectSettings.mockResolvedValueOnce(changed);
    expect(await runDev(first.id)).toMatchObject({ ok: false });
    expect(active.pty.kill).toHaveBeenCalledTimes(phase === 'after stop' ? 1 : 0);
    expect(active.trust.has(scope.root, commandDigest(devAction))).toBe(false);
    expect(active.spawn).toHaveBeenCalledOnce();
  });

  it('keeps a remembered command runnable when only unrelated parts of the file change', async () => {
    const moved = { ...echoAction, description: 'Renamed', icon: 'rocket' };
    active.projectSettings.mockResolvedValue({ ...snapshot, revision: 'other-revision',
      settings: { toolbar: { actions: [devAction, moved] } } } as unknown as ProjectSettingsSnapshot);
    expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, echo)).toMatchObject({ ok: true });
    expect(active.spawn).toHaveBeenCalledOnce();
  });

  describe('per-command authorization', () => {
    const build = { id: 'build', command: 'npm run build', description: 'Build', icon: 'hammer', terminal: 'iris' } as const;
    const request = { expectedScope: scope, actionIndex: 1, actionId: 'build', digest: commandDigest(build), cols: 80, rows: 24 };
    beforeEach(() => {
      active.projectSettings.mockResolvedValue({ ...snapshot,
        settings: { toolbar: { actions: [echoAction, build] } } } as unknown as ProjectSettingsSnapshot);
    });
    const prepare = async (): Promise<string> =>
      (await active.invoke(CHANNELS.PROJECT_COMMAND_PREPARE, request)).value.token;

    it('distinguishes unavailable trust from an empty list and still allows a one-time launch', async () => {
      await active.trust.revoke(scope.root);
      expect(await active.invoke(CHANNELS.COMMAND_TRUST_LIST, undefined)).toMatchObject({ ok: true, value: [] });
      vi.spyOn(active.trust, 'available', 'get').mockReturnValue(false);
      expect(await active.invoke(CHANNELS.COMMAND_TRUST_LIST, undefined)).toMatchObject({ ok: true, value: null });
      const { value } = await active.invoke(CHANNELS.PROJECT_COMMAND_PREPARE, request);
      expect(value.canRemember).toBe(false);
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...request, token: value.token })).toMatchObject({ ok: true });
      expect(active.trust.has(scope.root, request.digest)).toBe(false);
    });

    it.each(['prepare', 'run', 'verify'])('retires a missing command on %s before the next settings refresh', async phase => {
      if (phase === 'verify') active.projectSettings.mockResolvedValueOnce(snapshot);
      active.projectSettings.mockResolvedValueOnce(devSettings);
      const channel = phase === 'prepare' ? CHANNELS.PROJECT_COMMAND_PREPARE : CHANNELS.PROJECT_COMMAND_RUN;
      expect(await active.invoke(channel, echo)).toMatchObject({ ok: false });
      expect(active.trust.has(scope.root, echo.digest)).toBe(false);
      active.projectSettings.mockResolvedValue(snapshot);
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, echo)).toMatchObject({ ok: false });
      expect(active.spawn).not.toHaveBeenCalled();
    });

    it('broadcasts a watcher cleanup once to both windows and preserves the other grant', () => {
      const send = vi.fn();
      const win = { id: 877, isDestroyed: () => false, webContents: { isDestroyed: () => false, send } };
      const peer = { ...active.ctx, win } as unknown as WindowContext;
      const project = new EventEmitter();
      const unwire = wireBroadcasts(
        new EventEmitter() as SettingsManager,
        project as WindowContext['projectManager'],
        new EventEmitter() as WindowContext['gitManager'],
        active.manager, new EventEmitter() as WindowContext['agentSessionManager'],
        () => scope, () => null, active.ctx.win, active.trust,
      );
      registerContext(peer);
      active.send.mockClear();
      try {
        project.emit('toolbarChanged', scope.root, new Set(), { ...snapshot, exists: false });
        project.emit('toolbarChanged', scope.root, new Set(), { ...snapshot, diagnostics: ['incomplete'] });
        expect(send).not.toHaveBeenCalled();
        project.emit('toolbarChanged', scope.root, new Set(), snapshot);
        project.emit('toolbarChanged', scope.root, new Set(), snapshot);
        expect(active.trust.has(scope.root, echo.digest)).toBe(true);
        expect(active.trust.has(scope.root, commandDigest(devAction))).toBe(false);
        for (const listener of [active.send, send]) {
          expect(listener).toHaveBeenCalledExactlyOnceWith(EVENTS.COMMAND_TRUST_CHANGED, { root: scope.root });
        }
      } finally {
        unwire();
        removeContext(win.id);
      }
    });

    it('honors a revocation while refreshing the terminal environment', async () => {
      const pending = deferred<void>();
      const entered = deferred<void>();
      vi.spyOn(childEnvironment, 'refresh').mockImplementationOnce(async () => {
        entered.resolve();
        await pending.promise;
      });
      const running = active.invoke(CHANNELS.PROJECT_COMMAND_RUN, echo);
      await entered.promise;
      await active.trust.revoke(scope.root, echo.digest);
      pending.resolve();
      expect(await running).toMatchObject({ ok: false });
      expect(active.spawn).not.toHaveBeenCalled();
    });

    it.each([true, false])('remembers only an accepted system terminal launch (accepted=%s)', async accepted => {
      const external = { ...build, command: ' echo hello ', terminal: 'system' } as const;
      const identity = { ...request, digest: commandDigest(external) };
      active.projectSettings.mockResolvedValue({ ...snapshot,
        settings: { toolbar: { actions: [echoAction, external] } } } as unknown as ProjectSettingsSnapshot);
      const launch = vi.fn(async () => {
        if (!accepted) throw new Error('launch rejected');
        return 42;
      });
      vi.spyOn(systemTerminal, 'createSystemTerminalService').mockReturnValue({ launch });
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, identity)).toMatchObject({ ok: false });
      expect(launch).not.toHaveBeenCalled();
      const { value } = await active.invoke(CHANNELS.PROJECT_COMMAND_PREPARE, identity);
      expect(value.command).toBe(external.command);
      const result = await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...identity, remember: true, token: value.token });
      expect(launch).toHaveBeenCalledExactlyOnceWith(external.command, scope.root, expect.any(Object));
      expect(result.ok).toBe(accepted);
      expect(active.trust.has(scope.root, identity.digest)).toBe(accepted);
    });

    it('never runs a command just because another command of the project is remembered', async () => {
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, request)).toMatchObject({ ok: false });
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...request, token: 'forged', remember: true }))
        .toMatchObject({ ok: false });
      expect(active.spawn).not.toHaveBeenCalled();
      expect(active.trust.has(scope.root, request.digest)).toBe(false);
    });

    it('describes the command from disk and lets one confirmation start exactly one run', async () => {
      const confirmation = (await active.invoke(CHANNELS.PROJECT_COMMAND_PREPARE, request)).value;
      expect(confirmation).toMatchObject({ command: 'npm run build', cwd: scope.root, terminal: 'iris',
        repeat: 'new', stops: null, canRemember: true });
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...request, token: confirmation.token }))
        .toMatchObject({ ok: true });
      expect(active.trust.has(scope.root, request.digest)).toBe(false);
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...request, token: confirmation.token }))
        .toMatchObject({ ok: false });
      expect(active.spawn).toHaveBeenCalledOnce();
    });

    it('remembers only on request, only this command, and only after the terminal exists', async () => {
      active.spawn.mockImplementationOnce(() => { throw new Error('spawn failed'); });
      vi.spyOn(logger, 'error').mockImplementation(() => {});
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...request, token: await prepare(), remember: true }))
        .toMatchObject({ ok: false });
      expect(active.trust.has(scope.root, request.digest)).toBe(false);

      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...request, token: await prepare(), remember: true }))
        .toMatchObject({ ok: true });
      expect(active.trust.has(scope.root, request.digest)).toBe(true);
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, request)).toMatchObject({ ok: true });
    });

    it('binds a confirmation to the command, the window state and the absence of a revocation', async () => {
      const other = { ...request, digest: commandDigest({ ...build, command: 'npm run build -- --watch' }) };
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...other, token: await prepare() }))
        .toMatchObject({ ok: false });

      const reloaded = await prepare();
      active.commit();
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...request, token: reloaded }))
        .toMatchObject({ ok: false });

      const revoked = await prepare();
      await active.invoke(CHANNELS.PROJECT_COMMAND_TRUST_REVOKE, { expectedScope: scope });
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, { ...request, token: revoked, remember: true }))
        .toMatchObject({ ok: false });
      expect(active.spawn).not.toHaveBeenCalled();
      expect(active.trust.projects()).toEqual([]);
    });

    it('revokes one command without touching the others and reports it in the snapshot', async () => {
      const result = await active.invoke(CHANNELS.PROJECT_COMMAND_TRUST_REVOKE,
        { expectedScope: scope, digest: commandDigest(echoAction) });
      expect(result.value.commandTrust).toEqual([
        { digest: commandDigest(echoAction), remembered: false },
        { digest: request.digest, remembered: false },
      ]);
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, echo)).toMatchObject({ ok: false });
      expect(active.spawn).not.toHaveBeenCalled();
    });

    it('retires an authorization only when a complete configuration no longer has the command', async () => {
      const empty = { ...snapshot, settings: { toolbar: { actions: [] } } } as unknown as ProjectSettingsSnapshot;
      const read = () => active.invoke(CHANNELS.PROJECT_SETTINGS_GET, { expectedScope: scope });
      for (const unreliable of [{ exists: false }, { error: 'unreadable' }, { diagnostics: ['toolbar.actions[0] is invalid'] }]) {
        active.projectSettings.mockResolvedValueOnce({ ...empty, ...unreliable } as ProjectSettingsSnapshot);
        await read();
        expect(active.trust.has(scope.root, commandDigest(echoAction))).toBe(true);
      }
      active.projectSettings.mockResolvedValueOnce(empty);
      await read();
      expect(active.trust.projects()).toEqual([]);
      // Putting the same command back asks again.
      active.projectSettings.mockResolvedValue(snapshot);
      expect((await read()).value.commandTrust).toEqual([{ digest: commandDigest(echoAction), remembered: false }]);
    });

    it('asks again before replacing a run that was started from a different command', async () => {
      const old = { ...devAction, command: 'npm run old-dev' };
      await active.manager.restartCommandSession({ actionIndex: 0, actionId: 'dev', ...old, projectRoot: scope.root,
        projectGeneration: 1, cols: 80, rows: 24 }, null, async () => {});
      active.projectSettings.mockResolvedValue(devSettings);
      const previous = active.manager.commandSession(scope.root, 'dev')!.id;
      expect(await runDev(previous)).toMatchObject({ ok: false });
      expect(active.pty.kill).not.toHaveBeenCalled();
      const confirmation = (await active.invoke(CHANNELS.PROJECT_COMMAND_PREPARE, {
        expectedScope: scope, actionIndex: 0, actionId: 'dev', previousSessionId: previous, digest: commandDigest(devAction),
      })).value;
      expect(confirmation.stops).toBe('npm run old-dev');
      expect(await active.invoke(CHANNELS.PROJECT_COMMAND_RUN, {
        expectedScope: scope, actionIndex: 0, actionId: 'dev', previousSessionId: previous,
        digest: commandDigest(devAction), token: confirmation.token, cols: 80, rows: 24,
      })).toMatchObject({ ok: true });
      expect(active.pty.kill).toHaveBeenCalledOnce();
    });
  });

  it('never takes over a matching command in a different window', async () => {
    active.projectSettings.mockResolvedValue(devSettings);
    const owner = new TerminalSessionManager({ get: () => ({ advanced: { activeIdleThresholdSeconds: 2 } }) } as unknown as SettingsManager,
      { spawnFn: () => active.pty, processTreeKillFn: null, ptyExitWaitMs: 0 });
    const other = { ...active.ctx, win: { id: 877 }, terminalSessionManager: owner } as WindowContext;
    registerContext(other);
    try {
      await owner.restartCommandSession({ actionIndex: 0, actionId: 'dev', ...devAction, projectRoot: scope.root,
        projectGeneration: 1, cols: 80, rows: 24 }, null, async () => {});
      expect(await runDev(null)).toMatchObject({ ok: false });
      expect(active.pty.kill).not.toHaveBeenCalled();
      expect(active.spawn).not.toHaveBeenCalled();
    } finally {
      removeContext(other.win.id);
      await owner.shutdown();
    }
  });

  it.each(['blocked', 'stopped', 'download', 'failed', 'same-document', 'subframe'])(
    'preserves current input and output when a navigation is %s', async (kind) => {
      const { ctx, manager, session, invoke, event, emitNavigation, detachAgentOutputs } = active;
      const terminal = session();
      const request = event();
      const attachment = { expectedScope: scope, sessionId: terminal.id, attachmentId: 'current' };
      expect(await invoke(CHANNELS.SESSION_OUTPUT_ATTACH, attachment, request)).toMatchObject({ ok: true });
      emitNavigation('did-start-navigation', { isMainFrame: kind !== 'subframe', isSameDocument: kind === 'same-document' });
      if (kind === 'blocked') emitNavigation('will-navigate', { preventDefault: vi.fn() });
      if (kind === 'stopped' || kind === 'failed') emitNavigation('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', '', true);
      if (kind === 'same-document') emitNavigation('did-navigate-in-page', {}, '#heading', true);
      if (kind === 'subframe') emitNavigation('did-frame-navigate', {}, 'about:srcdoc', 200, 'OK', false);
      expect(ctx.rendererEpoch).toBe(0);
      expect(ctx.outputAttachment).toMatchObject({ attachmentId: 'current' });
      expect(detachAgentOutputs).not.toHaveBeenCalled();
      expect(manager.diagnostics()[0]).toMatchObject({ output: { deliveryEnabled: true } });
      expect(await invoke(CHANNELS.SESSION_INPUT, {
        expectedScope: scope, sessionId: terminal.id, data: 'YQ==',
      }, request)).toMatchObject({ ok: true, value: { accepted: true } });
      expect(active.pty.write).toHaveBeenCalledWith(Buffer.from('a'));
    },
  );

  it('does not cancel a delayed toolbar launch for an uncommitted navigation', async () => {
    const pendingSettings = deferred<ProjectSettingsSnapshot>();
    active.projectSettings.mockReturnValueOnce(pendingSettings.promise);
    const launch = active.invoke(CHANNELS.PROJECT_COMMAND_RUN, echo);
    active.emitNavigation('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    active.emitNavigation('will-navigate', { preventDefault: vi.fn() });
    pendingSettings.resolve(snapshot);
    expect(await launch).toMatchObject({ ok: true, value: { kind: 'iris' } });
    expect(active.spawn).toHaveBeenCalledOnce();
  });

  it('serializes a PTY write rejection as a failure instead of successful I/O', async () => {
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const terminal = active.session();
    vi.mocked(active.pty.write).mockImplementationOnce(() => { throw new Error('closed pipe'); });
    expect(await active.invoke(CHANNELS.SESSION_INPUT, {
      expectedScope: scope, sessionId: terminal.id, data: 'YQ==',
    })).toMatchObject({ ok: false, error: {
      code: 'SessionInputRejected', domain: 'session', retryable: false,
      details: { reason: 'pty-write-failed' },
    } });
    expect(active.pty.write).toHaveBeenCalledOnce();
    expect(errorLog).toHaveBeenCalledOnce();
  });

  it('rejects an expired replay quietly while keeping malformed replay requests visible', async () => {
    const terminal = active.session();
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const payload = { sessionId: terminal.id, expectedScope: scope, cols: 80, rows: 24 };
    await active.invoke(CHANNELS.SESSION_OUTPUT_ATTACH, { ...payload, attachmentId: 'latest' });
    expect(await active.invoke(CHANNELS.SESSION_SCROLLBACK, { ...payload, attachmentId: 'old' }))
      .toMatchObject({ ok: false, error: { code: 'ReplayAttachmentExpired' } });
    expect(await active.invoke(CHANNELS.SESSION_SCROLLBACK, { ...payload, attachmentId: 'latest' }))
      .toMatchObject({ ok: true });
    expect(errorLog).not.toHaveBeenCalled();
    expect(await active.invoke(CHANNELS.SESSION_SCROLLBACK, payload)).toMatchObject({ ok: false });
    expect(errorLog).toHaveBeenCalledOnce();
  });

  it.each([CHANNELS.SESSION_INPUT, CHANNELS.SESSION_RESIZE])('retires late %s quietly during and after close', async channel => {
    const terminal = active.session();
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const changed = vi.fn();
    active.manager.on('sessionStateChanged', changed);
    const close = active.manager.closeSession(terminal.id);
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ patch: { closing: true } }));
    const payload = { expectedScope: scope, sessionId: terminal.id, data: 'YQ==', cols: 100, rows: 30 };
    expect(await active.invoke(channel, payload)).toMatchObject({ ok: false, error: { code: 'SessionClosing' } });
    await close;
    expect(await active.invoke(channel, payload)).toMatchObject({ ok: false, error: { code: 'SessionNotFound' } });
    expect(active.pty.write).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
    // An unknown ID remains a genuine error, not a closed-session receipt.
    await active.invoke(channel, { ...payload, sessionId: 'unknown' });
    expect(errorLog).toHaveBeenCalledOnce();
  });

  it.each([CHANNELS.SESSION_INPUT, CHANNELS.SESSION_RESIZE])('rejects %s after the PTY has exited', async (channel) => {
    const terminal = active.session();
    active.pty.kill();
    expect(await active.invoke(channel, {
      expectedScope: scope, sessionId: terminal.id, data: 'YQ==', cols: 100, rows: 30,
    })).toMatchObject({ ok: false, error: { domain: 'session', details: { reason: 'pty-exited' } } });
    expect(active.pty.write).not.toHaveBeenCalled();
  });
});
