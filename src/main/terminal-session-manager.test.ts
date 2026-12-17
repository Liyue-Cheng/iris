import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import type { SettingsManager } from './settings-manager';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import {
  ensureFocusScriptCurrent,
  FOCUS_CONTEXT_SCRIPT,
  POSIX_FOCUS_CONTEXT_SCRIPT,
  removeIrisHookHandlers,
} from './agent-injection';
import { logger } from './logger';
import { createPlatformServices } from './platform';
import * as processTree from './platform/process-tree';
import { TerminalSessionManager, type CreateSessionInput, type PtySpawnFn } from './terminal-session-manager';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function fakePty(): IPty {
  const disposable = { dispose: vi.fn() };
  const exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>();
  const pty = {
    pid: 4242,
    onData: vi.fn(() => disposable),
    onExit: vi.fn((listener: (event: { exitCode: number; signal?: number }) => void) => {
      exitListeners.add(listener);
      return { dispose: vi.fn(() => exitListeners.delete(listener)) };
    }),
    write: vi.fn(),
    resize: vi.fn(),
    clear: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    kill: vi.fn(() => {
      for (const listener of [...exitListeners]) listener({ exitCode: 1 });
    }),
  } as unknown as IPty;
  return pty;
}

function controllablePty(): {
  pty: IPty;
  emitData: (data: string) => void;
  emitExit: (exitCode?: number) => void;
} {
  const dataListeners = new Set<(data: string) => void>();
  const exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>();
  const emitData = (data: string): void => {
    for (const listener of [...dataListeners]) listener(data);
  };
  const emitExit = (exitCode = 1): void => {
    for (const listener of [...exitListeners]) listener({ exitCode });
  };
  const pty = {
    pid: 4242,
    onData: vi.fn((listener: (data: string) => void) => {
      dataListeners.add(listener);
      return { dispose: vi.fn(() => dataListeners.delete(listener)) };
    }),
    onExit: vi.fn((listener: (event: { exitCode: number; signal?: number }) => void) => {
      exitListeners.add(listener);
      return { dispose: vi.fn(() => exitListeners.delete(listener)) };
    }),
    write: vi.fn(),
    resize: vi.fn(),
    clear: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    kill: vi.fn(),
  } as unknown as IPty;
  return { pty, emitData, emitExit };
}

function fakeSettingsManager(): SettingsManager {
  return {
    get: () => ({
      agents: [{ id: 'shell', label: 'shell', command: '' }],
      appearance: { theme: 'rose-pine' },
      advanced: { activeIdleThresholdSeconds: 2 },
    }),
  } as unknown as SettingsManager;
}

async function spawnEnvFor(
  input: Pick<CreateSessionInput, 'docPath' | 'workspacePath'> & Partial<Pick<CreateSessionInput, 'projectRoot'>>,
): Promise<Record<string, string>> {
  let capturedEnv: Record<string, string> | null = null;
  const spawnFn: PtySpawnFn = (_file, _args, options) => {
    capturedEnv = { ...options.env };
    return fakePty();
  };
  const manager = new TerminalSessionManager(fakeSettingsManager(), {
    spawnFn,
    processTreeKillFn: null,
    ptyExitWaitMs: 0,
  });
  manager.createSession({
    ...input,
    agentId: 'shell',
    projectRoot: input.projectRoot ?? process.cwd(),
    projectGeneration: 1,
    cols: 80,
    rows: 24,
  });
  await manager.shutdown();
  if (!capturedEnv) throw new Error('PTY spawn did not capture an environment');
  return capturedEnv;
}

describe('dedicated project toolbar terminals', () => {
  const input = {
    actionId: 'dev', actionIndex: 0, description: 'Dev', command: 'npm run dev',
    projectRoot: process.cwd(), projectGeneration: 1, cols: 90, rows: 24,
  };
  const verify = async () => {};

  it('leaves a running terminal alone if client enumeration fails', async () => {
    const first = controllablePty();
    const platform = createPlatformServices('win32');
    platform.processTree.clients = vi.fn().mockRejectedValue(new Error('unavailable'));
    const spawn = vi.fn<PtySpawnFn>(() => first.pty);
    const manager = new TerminalSessionManager(fakeSettingsManager(), { platform, spawnFn: spawn });
    const old = await manager.restartCommandSession(input, null, verify);
    await expect(manager.restartCommandSession(input, old.id, verify)).rejects.toThrow();
    expect(first.pty.kill).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledOnce();
    expect(manager.get(old.id)?.restarting).toBe(false);
    first.emitExit();
    await manager.shutdown();
  });

  it('allows a graceful exit after the ordinary two-second close timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = controllablePty();
    vi.mocked(first.pty.kill).mockImplementation(() => { setTimeout(() => first.emitExit(), 2600); });
    const spawn = vi.fn<PtySpawnFn>(() => fakePty()).mockReturnValueOnce(first.pty);
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      platform: createPlatformServices('win32'), spawnFn: spawn, processTreeKillFn: null,
    });
    const old = await manager.restartCommandSession(input, null, verify);
    const run = manager.restartCommandSession(input, old.id, verify);
    await vi.advanceTimersByTimeAsync(2700);
    expect((await run).replacesSessionId).toBe(old.id);
    expect(spawn).toHaveBeenCalledTimes(2);
    await manager.shutdown();
  });

  it('blocks on a live client, then retries without waiting on a previously exited PID', async () => {
    const platform = createPlatformServices('win32');
    platform.processTree.clients = vi.fn().mockResolvedValue([123, 456]);
    const alive = vi.spyOn(processTree, 'isProcessAlive').mockImplementation(pid => pid === 456);
    const spawn = vi.fn<PtySpawnFn>(() => fakePty());
    const manager = new TerminalSessionManager(fakeSettingsManager(), { platform, spawnFn: spawn, ptyExitWaitMs: 20 });
    const old = await manager.restartCommandSession(input, null, verify);
    await expect(manager.restartCommandSession(input, old.id, verify)).rejects.toThrow();
    expect(spawn).toHaveBeenCalledOnce();
    alive.mockImplementation(pid => pid === 123);
    expect((await manager.restartCommandSession(input, old.id, verify)).replacesSessionId).toBe(old.id);
    expect(alive.mock.calls.filter(([pid]) => pid === 123)).toHaveLength(1);
    expect(spawn).toHaveBeenCalledTimes(2);
    await manager.shutdown();
  });

  it('waits for exit, retains the slot across reordering and ignores a late exit', async () => {
    const first = controllablePty();
    const spawn = vi.fn<PtySpawnFn>(() => fakePty()).mockReturnValueOnce(first.pty);
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: spawn, platform: createPlatformServices('win32'), processTreeKillFn: null, ptyExitWaitMs: 500,
    });
    const old = await manager.restartCommandSession(input, null, verify);
    const separate = manager.createCommandSession(input);
    expect(spawn.mock.calls[0]?.[1]).not.toContain('-NoExit');
    expect(spawn.mock.calls[0]?.[1]).not.toContain('/k');
    const run = manager.restartCommandSession({ ...input, actionIndex: 3, command: 'changed' }, old.id, verify);
    await vi.waitFor(() => expect(first.pty.kill).toHaveBeenCalledOnce());
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(manager.get(old.id)?.restarting).toBe(true);
    first.emitExit();
    const next = await run;
    first.emitExit();
    expect(next).toMatchObject({ replacesSessionId: old.id, toolbarCommand: { id: 'dev', command: 'changed' } });
    expect(manager.list().map(s => s.id)).toEqual([next.id, separate.id]);
    expect(manager.get(next.id)?.state).toBe('idle');
    await manager.shutdown();
  });

  it('fails closed on timeout, keeps the previous output and allows a retry after late exit', async () => {
    const first = controllablePty();
    const spawn = vi.fn<PtySpawnFn>(() => fakePty()).mockReturnValueOnce(first.pty);
    const manager = new TerminalSessionManager(fakeSettingsManager(), { spawnFn: spawn, processTreeKillFn: null, ptyExitWaitMs: 1 });
    const old = await manager.restartCommandSession(input, null, verify);
    first.emitData('first output');
    await expect(manager.restartCommandSession(input, old.id, verify)).rejects.toThrow();
    expect(manager.list()).toHaveLength(1);
    expect(spawn).toHaveBeenCalledOnce();
    first.emitExit();
    const replay = await manager.prepareReplay(old.id, 90, 24);
    expect(Buffer.from(replay!.data, 'base64').toString()).toContain('first output');
    await manager.restartCommandSession(input, old.id, verify);
    expect(spawn).toHaveBeenCalledTimes(2);
    await manager.shutdown();
  });

  it.each(['manual close', 'reanchor', 'remove', 'settings revision', 'failed spawn'])(
    'does not replace an invalidated session after %s', async reason => {
      const first = controllablePty();
      const spawn = vi.fn<PtySpawnFn>(() => { throw new Error('spawn failed'); }).mockReturnValueOnce(first.pty);
      const manager = new TerminalSessionManager(fakeSettingsManager(), {
        spawnFn: spawn, processTreeKillFn: null, ptyExitWaitMs: 500,
      });
      const old = await manager.restartCommandSession(input, null, verify);
      let invalid = false;
      const run = manager.restartCommandSession(input, old.id, async () => {
        if (invalid) throw new Error('settings changed');
      });
      await vi.waitFor(() => expect(first.pty.kill).toHaveBeenCalledOnce());
      invalid = reason === 'settings revision';
      const close = reason === 'manual close' ? manager.closeSession(old.id) : undefined;
      if (reason === 'reanchor') manager.reanchor(old.id, 'other.md');
      if (reason === 'remove') manager.reconcileCommands({ root: input.projectRoot, generation: 1 }, new Set());
      first.emitExit();
      await expect(run).rejects.toThrow();
      await close;
      expect(first.pty.kill).toHaveBeenCalledOnce();
      expect(spawn).toHaveBeenCalledTimes(reason === 'failed spawn' ? 2 : 1);
      if (reason !== 'manual close') expect(manager.get(old.id)?.state).toBe('exited');
      await manager.shutdown();
    },
  );
});

describe('session input bytes', () => {
  it('writes high-bit legacy mouse coordinates and UTF-8 text to the PTY unchanged', async () => {
    const pty = fakePty();
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => pty, processTreeKillFn: null, ptyExitWaitMs: 0,
    });
    try {
      const session = manager.createSession({
        docPath: null, agentId: 'shell', projectRoot: process.cwd(),
        projectGeneration: 1, cols: 220, rows: 40,
      });
      const mouse = Buffer.from([0x1b, 0x5b, 0x4d, 0x20, 0xc8, 0xff]);
      const text = Buffer.from('中文\r', 'utf8');
      expect(manager.sendInput(session.id, mouse.toString('base64'))).toEqual({ accepted: true });
      expect(manager.sendInput(session.id, text.toString('base64'))).toEqual({ accepted: true });
      expect(pty.write).toHaveBeenNthCalledWith(1, mouse);
      expect(pty.write).toHaveBeenNthCalledWith(2, text);
    } finally {
      await manager.shutdown();
    }
  });
});

describe('session context environment', () => {
  it('runs an arbitrary custom launcher command without an injection mode', async () => {
    let capturedArgs: string[] = [];
    const command = 'custom-agent --profile work';
    const settingsManager = {
      get: () => ({
        agents: [{ id: 'custom', label: 'Custom agent', command }],
        advanced: { activeIdleThresholdSeconds: 2 },
      }),
    } as unknown as SettingsManager;
    const manager = new TerminalSessionManager(settingsManager, {
      spawnFn: (_file, args) => {
        capturedArgs = [...args];
        return fakePty();
      },
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });

    const session = manager.createSession({
      docPath: '.iris/issue/custom.md',
      agentId: 'custom',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });

    expect(capturedArgs.some((arg) => arg.includes(command))).toBe(true);
    if (process.platform === 'win32') {
      expect(capturedArgs.includes('-NoExit') || capturedArgs.includes('/k')).toBe(true);
    } else {
      expect(capturedArgs).toContain('-ilc');
    }
    expect(session.agentId).toBe('custom');
    expect(session.displayName).toBe('Custom agent');
    await manager.shutdown();
  });

  it('runs a project toolbar command in a fresh root hub session', async () => {
    let capturedArgs: string[] = [];
    let capturedCwd = '';
    let capturedEnv: Record<string, string> = {};
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: (_file, args, options) => {
        capturedArgs = [...args];
        capturedCwd = options.cwd;
        capturedEnv = { ...options.env };
        return fakePty();
      },
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });
    const command = 'npm run verify';
    const session = manager.createCommandSession({
      actionIndex: 2,
      actionId: 'verify',
      description: 'Verify project',
      command,
      projectRoot: process.cwd(),
      projectGeneration: 3,
      cols: 100,
      rows: 30,
    });

    expect(capturedArgs.some((arg) => arg.includes(command))).toBe(true);
    expect(capturedCwd).toBe(process.cwd());
    expect(capturedEnv.IRIS_PROJECT_ROOT).toBe(process.cwd());
    expect(capturedEnv.FOCUS_DOC).toBeUndefined();
    expect(capturedEnv.IRIS_WORKSPACE_PATH).toBe('.iris/default');
    expect(session).toMatchObject({
      docPath: null,
      workspacePath: '.iris/default',
      agentId: 'project-action:verify',
      displayName: 'Verify project',
      projectGeneration: 3,
    });
    await manager.shutdown();
  });

  it('injects the project root and focus without a hub workspace for a document session', async () => {
    vi.stubEnv('IRIS_WORKSPACE_PATH', '.iris/stale-workspace');
    vi.stubEnv('IRIS_PROJECT_ROOT', join(tmpdir(), 'stale-iris-project'));
    const projectRoot = join(process.cwd(), 'fixtures', 'sample-project');

    const env = await spawnEnvFor({
      docPath: '.iris/issue/example.md',
      workspacePath: '.iris/ignored-workspace',
      projectRoot,
    });

    expect(env.FOCUS_DOC).toBe('.iris/issue/example.md');
    expect(env.IRIS_PROJECT_ROOT).toBe(projectRoot);
    expect(env.IRIS_WORKSPACE_PATH).toBeUndefined();
  });

  it('injects the root workspace for a root hub session', async () => {
    vi.stubEnv('FOCUS_DOC', '.iris/issue/stale-focus.md');
    vi.stubEnv('IRIS_PROJECT_ROOT', join(tmpdir(), 'stale-iris-project'));

    const env = await spawnEnvFor({ docPath: null });

    expect(env.FOCUS_DOC).toBeUndefined();
    expect(env.IRIS_WORKSPACE_PATH).toBe('.iris/default');
    expect(env.IRIS_PROJECT_ROOT).toBe(process.cwd());
  });

  it('injects the actual nested workspace for a nested hub session', async () => {
    const env = await spawnEnvFor({
      docPath: null,
      workspacePath: '.iris/areas/platform',
    });

    expect(env.FOCUS_DOC).toBeUndefined();
    expect(env.IRIS_WORKSPACE_PATH).toBe('.iris/areas/platform');
    expect(env.IRIS_PROJECT_ROOT).toBe(process.cwd());
  });
});

describe('session shutdown', () => {
  it('drains only the requested project generation and remains reusable', async () => {
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => fakePty(),
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });
    const root = process.cwd();
    manager.createSession({
      docPath: null,
      agentId: 'shell',
      projectRoot: root,
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });
    const current = manager.createSession({
      docPath: null,
      agentId: 'shell',
      projectRoot: root,
      projectGeneration: 2,
      cols: 80,
      rows: 24,
    });

    await manager.closeProject({ root, generation: 1 });

    expect(manager.list().map((item) => item.id)).toEqual([current.id]);
    await manager.shutdown();
  });

  it('closes ConPTY without preemptively killing its clients and waits for exit', async () => {
    const order: string[] = [];
    const controlled = controllablePty();
    const spawnFn: PtySpawnFn = () => controlled.pty;
    const processTreeKillFn = vi.fn(async (pid: number) => {
      order.push(`tree:${pid}`);
      controlled.emitExit();
      order.push('exit');
    });
    vi.mocked(controlled.pty.kill).mockImplementation(() => {
      order.push('pty.kill');
      controlled.emitExit();
    });
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn,
      platform: createPlatformServices('win32'),
      processTreeKillFn,
      ptyExitWaitMs: 100,
    });
    manager.createSession({
      docPath: null,
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });

    const firstShutdown = manager.shutdown();
    const secondShutdown = manager.shutdown();
    expect(secondShutdown).toBe(firstShutdown);
    await firstShutdown;

    expect(processTreeKillFn).not.toHaveBeenCalled();
    expect(controlled.pty.write).not.toHaveBeenCalled();
    expect(order).toEqual(['pty.kill']);
    expect(manager.list()).toEqual([]);
  });

  it('still closes node-pty when process-tree termination fails', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const controlled = controllablePty();
    vi.mocked(controlled.pty.kill).mockImplementation(() => controlled.emitExit());
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => controlled.pty,
      platform: createPlatformServices('linux'),
      processTreeKillFn: vi.fn().mockRejectedValue(new Error('taskkill failed')),
      ptyExitWaitMs: 100,
    });
    const session = manager.createSession({
      docPath: null,
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });

    await expect(manager.closeSession(session.id)).resolves.toBeUndefined();

    expect(controlled.pty.kill).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      'session',
      expect.stringContaining('process-tree kill failed'),
      expect.any(Error),
    );
    expect(manager.list()).toEqual([]);
  });

  it('returns the shared not-found error when closing an unknown terminal session', async () => {
    const manager = new TerminalSessionManager(fakeSettingsManager());
    await expect(manager.closeSession('missing')).rejects.toMatchObject({
      name: 'TerminalSessionError',
      code: 'SessionNotFound',
    });
  });
});

describe('Iris-initiated document moves', () => {
  it('retargets linked sessions to the new path so the later unlink cannot orphan them', async () => {
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => fakePty(),
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });
    const session = manager.createSession({
      docPath: '.iris/default/issue/a.md',
      workspacePath: '.iris/default',
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });
    const changed: Array<{ sessionId: string; patch: Record<string, unknown> }> = [];
    manager.on('sessionStateChanged', (event) => changed.push(event));

    manager.retargetDocuments(
      [{ from: '.iris/default/issue/a.md', to: '.iris/default/issue/auth/a.md' }],
      { root: process.cwd(), generation: 1 },
    );
    expect(manager.get(session.id)).toMatchObject({ docPath: '.iris/default/issue/auth/a.md' });
    expect(changed).toEqual([
      expect.objectContaining({
        sessionId: session.id,
        patch: { docPath: '.iris/default/issue/auth/a.md', workspacePath: '.iris/default' },
      }),
    ]);

    // The watcher batch for the rename arrives afterwards.
    manager.reanchorDeletedDocuments([
      { kind: 'unlink', path: '.iris/default/issue/a.md' },
      { kind: 'add', path: '.iris/default/issue/auth/a.md' },
    ]);
    expect(manager.get(session.id)?.docPath).toBe('.iris/default/issue/auth/a.md');
    expect(manager.get(session.id)?.orphanedDocPath ?? null).toBeNull();

    // Another project's generation is never touched.
    manager.retargetDocuments(
      [{ from: '.iris/default/issue/auth/a.md', to: '.iris/default/issue/x.md' }],
      { root: process.cwd(), generation: 2 },
    );
    expect(manager.get(session.id)?.docPath).toBe('.iris/default/issue/auth/a.md');
    manager.retargetDocuments(
      [{ from: '.iris/default/issue/auth/a.md', to: '.iris/release/issue/a.md' }],
      { root: process.cwd(), generation: 1 },
    );
    manager.reanchorDeletedDocuments([{ kind: 'unlinkDir', path: '.iris/default/issue/auth' }]);
    expect(manager.get(session.id)).toMatchObject({
      docPath: '.iris/release/issue/a.md', workspacePath: '.iris/release',
    });
    await manager.shutdown();
  });
});

describe('external document deletion recovery', () => {
  it('moves every linked session to its workspace and records the deleted path', async () => {
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => fakePty(),
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });
    const session = manager.createSession({
      docPath: '.iris/platform/issue/deleted.md',
      workspacePath: '.iris/platform',
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });
    const changed: Array<{ sessionId: string; patch: Record<string, unknown> }> = [];
    manager.on('sessionStateChanged', (event) => changed.push(event));

    manager.reanchorDeletedDocuments([
      { kind: 'unlink', path: '.iris/platform/issue/deleted.md' },
    ]);

    expect(manager.get(session.id)).toMatchObject({
      docPath: null,
      workspacePath: '.iris/platform',
      orphanedDocPath: '.iris/platform/issue/deleted.md',
    });
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({
      sessionId: session.id,
      patch: {
        docPath: null,
        workspacePath: '.iris/platform',
        orphanedDocPath: '.iris/platform/issue/deleted.md',
      },
    });

    // Watcher retries and duplicate batches must be idempotent.
    manager.reanchorDeletedDocuments([
      { kind: 'unlink', path: '.iris/platform/issue/deleted.md' },
    ]);
    expect(changed).toHaveLength(1);
    await manager.shutdown();
  });

  it('falls back to the project root when the owning workspace is removed', async () => {
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => fakePty(),
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });
    const session = manager.createSession({
      docPath: '.iris/platform/issue/deleted.md',
      workspacePath: '.iris/platform',
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });

    manager.reanchorDeletedDocuments([
      { kind: 'unlinkDir', path: '.iris/platform' },
    ]);

    expect(manager.get(session.id)).toMatchObject({
      docPath: null,
      workspacePath: '.iris/default',
      orphanedDocPath: '.iris/platform/issue/deleted.md',
    });
    await manager.shutdown();
  });

  it('does not mark a path that was restored in the same watcher batch', async () => {
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => fakePty(),
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });
    const session = manager.createSession({
      docPath: '.iris/issue/restored.md',
      workspacePath: '.iris',
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });

    manager.reanchorDeletedDocuments([
      { kind: 'unlink', path: '.iris/issue/restored.md' },
      { kind: 'add', path: '.iris/issue/restored.md' },
    ]);

    expect(manager.get(session.id)).toMatchObject({
      docPath: '.iris/issue/restored.md',
      workspacePath: '.iris',
    });
    expect(manager.get(session.id)?.orphanedDocPath).toBeUndefined();
    await manager.shutdown();
  });

  it('ignores restored descendants and sessions outside the active project scope', async () => {
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => fakePty(),
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });
    const current = manager.createSession({
      docPath: '.iris/platform/issue/current.md',
      workspacePath: '.iris/platform',
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 2,
      cols: 80,
      rows: 24,
    });
    const stale = manager.createSession({
      docPath: '.iris/platform/issue/stale.md',
      workspacePath: '.iris/platform',
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });

    manager.reanchorDeletedDocuments(
      [
        { kind: 'unlinkDir', path: '.iris/platform' },
        { kind: 'addDir', path: '.iris/platform/issue' },
      ],
      { root: process.cwd(), generation: 2 },
    );

    expect(manager.get(current.id)?.orphanedDocPath).toBeUndefined();
    expect(manager.get(stale.id)?.orphanedDocPath).toBeUndefined();
    await manager.shutdown();
  });

  it('lets an explicit re-anchor override the fallback workspace and warning', async () => {
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => fakePty(),
      processTreeKillFn: null,
      ptyExitWaitMs: 0,
    });
    const session = manager.createSession({
      docPath: '.iris/platform/issue/deleted.md',
      workspacePath: '.iris/platform',
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 80,
      rows: 24,
    });
    manager.reanchorDeletedDocuments([
      { kind: 'unlink', path: '.iris/platform/issue/deleted.md' },
    ]);

    const restored = manager.reanchor(session.id, null, '.iris');

    expect(restored).toMatchObject({
      docPath: null,
      workspacePath: '.iris',
      orphanedDocPath: null,
    });
    await manager.shutdown();
  });
});

describe('focus-context PowerShell contract', () => {
  it('keeps all Iris-owned hook prompts in English', () => {
    expect(FOCUS_CONTEXT_SCRIPT).not.toMatch(/[\u3400-\u9fff]/u);
  });

  it.runIf(process.platform === 'win32')(
    'distinguishes document, hub, and ordinary external terminals',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'iris-focus-context-'));
      const scriptPath = join(dir, 'focus-context.ps1');
      writeFileSync(scriptPath, `\uFEFF${FOCUS_CONTEXT_SCRIPT}`, 'utf8');

      const run = (context: { focus?: string; workspace?: string }): string => {
        const env = { ...process.env };
        delete env.IRIS_PROJECT_ROOT;
        delete env.FOCUS_DOC;
        delete env.IRIS_WORKSPACE_PATH;
        if (context.focus) env.FOCUS_DOC = context.focus;
        if (context.workspace) env.IRIS_WORKSPACE_PATH = context.workspace;
        return execFileSync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
          { cwd: process.cwd(), env, encoding: 'utf8' },
        );
      };

      try {
        expect(run({})).toBe('');

        const focusPath = 'fixtures/sample-project/.iris/default/status/architecture.md';
        const documentOutput = run({ focus: focusPath });
        expect(documentOutput).toContain(`focused document: ${focusPath}`);
        expect(documentOutput).toContain(`<iris-focus path="${focusPath}">`);
        expect(documentOutput).not.toContain('<iris-workspace');

        const rootHubOutput = run({ workspace: '.iris/default' });
        expect(rootHubOutput).toContain('workspace: .iris/default');
        expect(rootHubOutput).toContain('<iris-workspace path=".iris/default">');
        expect(rootHubOutput).toContain('This is a project-root hub session');
        expect(rootHubOutput).toContain('FOCUS_DOC is unset');
        expect(rootHubOutput).toContain('Do not read or infer a focused document');
        expect(rootHubOutput).toContain('</iris-workspace>');
        expect(rootHubOutput).not.toContain('<iris-software');
        expect(rootHubOutput).not.toContain('<iris-project');
        expect(rootHubOutput).not.toContain('<iris-user');
        expect(rootHubOutput).not.toContain('<iris-focus path=');

        const nestedHubOutput = run({ workspace: '.iris/areas/platform' });
        expect(nestedHubOutput).toContain('<iris-workspace path=".iris/areas/platform">');
        expect(nestedHubOutput).toContain(
          'This is a workspace hub session opened from .iris/areas/platform',
        );
        expect(nestedHubOutput).toContain('Do not read or infer a focused document');
        expect(nestedHubOutput).not.toContain('<iris-focus path=');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});

describe('Iris hook config removal', () => {
  it('removes only Iris handlers and preserves unrelated config', () => {
    const otherHandler = { type: 'command', command: 'write-host keep-me' };
    const config: Record<string, unknown> = {
      theme: 'custom',
      hooks: {
        SessionStart: [
          {
            matcher: 'startup',
            hooks: [
              { type: 'command', command: 'powershell -File "C:/Users/me/.iris/focus-context.ps1"' },
              otherHandler,
            ],
          },
          {
            matcher: 'resume',
            hooks: [{ type: 'command', command: 'powershell -File focus-context.ps1' }],
          },
        ],
        PreToolUse: [{ hooks: [{ type: 'command', command: 'audit-tool' }] }],
      },
    };

    expect(removeIrisHookHandlers(config, 'SessionStart')).toBe(true);
    expect(config).toEqual({
      theme: 'custom',
      hooks: {
        SessionStart: [{ matcher: 'startup', hooks: [otherHandler] }],
        PreToolUse: [{ hooks: [{ type: 'command', command: 'audit-tool' }] }],
      },
    });
  });

  it('does not rewrite config when no Iris handler exists', () => {
    const config: Record<string, unknown> = {
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'keep-me' }] }] },
    };
    const before = structuredClone(config);

    expect(removeIrisHookHandlers(config, 'SessionStart')).toBe(false);
    expect(config).toEqual(before);
  });
});

describe('focus-context script lifecycle', () => {
  it('creates missing scripts, updates stale scripts, and leaves current scripts untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iris-focus-script-sync-'));
    const scriptPath = join(dir, process.platform === 'win32' ? 'focus-context.ps1' : 'focus-context.sh');
    const expected = process.platform === 'win32'
      ? `\uFEFF${FOCUS_CONTEXT_SCRIPT}`
      : POSIX_FOCUS_CONTEXT_SCRIPT;

    try {
      await expect(ensureFocusScriptCurrent(scriptPath)).resolves.toEqual({
        path: scriptPath,
        action: 'created',
      });
      const current = readFileSync(scriptPath, 'utf8');
      expect(current).toBe(expected);

      writeFileSync(scriptPath, '\uFEFF# stale Iris focus-context', 'utf8');
      await expect(ensureFocusScriptCurrent(scriptPath)).resolves.toEqual({
        path: scriptPath,
        action: 'updated',
      });
      expect(readFileSync(scriptPath, 'utf8')).toBe(current);

      await expect(ensureFocusScriptCurrent(scriptPath)).resolves.toEqual({
        path: scriptPath,
        action: 'unchanged',
      });
      expect(readFileSync(scriptPath, 'utf8')).toBe(current);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('terminal scrollback compatibility', () => {
  it('emits only for the attached runtime and rejects stale detach tokens', async () => {
    const controlled = controllablePty();
    vi.mocked(controlled.pty.kill).mockImplementation(() => controlled.emitExit());
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => controlled.pty,
      processTreeKillFn: null,
      ptyExitWaitMs: 100,
    });
    const session = manager.createSession({
      docPath: null,
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 20,
      rows: 5,
    });
    const output: string[] = [];
    manager.on('sessionOutput', (payload: { data: string }) => {
      output.push(Buffer.from(payload.data, 'base64').toString());
    });

    controlled.emitData('hidden');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(output).toEqual([]);

    expect(manager.attachOutput(session.id, 'runtime:2')).toBe(true);
    controlled.emitData('visible');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(output).toEqual(['visible']);

    manager.detachOutput('runtime:1');
    controlled.emitData('still-visible');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(output).toEqual(['visible', 'still-visible']);

    manager.detachOutput('runtime:2');
    controlled.emitData('hidden-again');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(output).toEqual(['visible', 'still-visible']);
    await manager.shutdown();
  });

  it('answers OSC color queries in main while keeping queries out of snapshots', async () => {
    const controlled = controllablePty();
    vi.mocked(controlled.pty.kill).mockImplementation(() => controlled.emitExit());
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => controlled.pty,
      processTreeKillFn: null,
      ptyExitWaitMs: 100,
    });
    const session = manager.createSession({
      docPath: null,
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 20,
      rows: 5,
    });

    controlled.emitData('before\x1b]10;');
    controlled.emitData('?\x07after');
    const replay = await manager.prepareReplay(session.id, 20, 5);
    const ansi = Buffer.from(replay.data, 'base64').toString('utf8');

    expect(controlled.pty.write).toHaveBeenCalledWith(
      '\x1b]10;rgb:e0e0/dede/f4f4\x1b\\',
    );
    expect(ansi).toContain('beforeafter');
    expect(ansi).not.toContain(']10;?');
    await manager.shutdown();
  });

  it('preserves history when a synchronized Codex redraw clears the display', async () => {
    const controlled = controllablePty();
    vi.mocked(controlled.pty.kill).mockImplementation(() => controlled.emitExit());
    const manager = new TerminalSessionManager(fakeSettingsManager(), {
      spawnFn: () => controlled.pty,
      processTreeKillFn: null,
      ptyExitWaitMs: 100,
    });
    const session = manager.createSession({
      docPath: null,
      agentId: 'shell',
      projectRoot: process.cwd(),
      projectGeneration: 1,
      cols: 20,
      rows: 5,
    });

    controlled.emitData(
      Array.from({ length: 12 }, (_, index) => `old-${index}\r\n`).join(''),
    );
    // Codex inserts history with a partial DECSTBM region, resets it, then
    // redraws in a synchronized frame. Split every boundary as ConPTY may do.
    controlled.emitData('\x1b[2;4');
    controlled.emitData('r\x1b[');
    controlled.emitData('r\x1b[?20');
    controlled.emitData('26h\x1b[2');
    controlled.emitData('J\x1b[Hnew-1\r\nnew-2\x1b[?2026l');

    const replay = await manager.prepareReplay(session.id, 20, 5);
    const ansi = Buffer.from(replay.data, 'base64').toString('utf8');

    expect(ansi).toContain('old-8');
    expect(ansi).toContain('old-11');
    expect(ansi).toContain('new-1');
    expect(ansi).toContain('new-2');
    expect(ansi).not.toContain('\x1b[2;4r');

    await manager.shutdown();
  });
});
