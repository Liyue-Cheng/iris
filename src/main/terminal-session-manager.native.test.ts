import { expect, it, vi } from 'vitest';
import type { SettingsManager } from './settings-manager';
import { TerminalSessionManager } from './terminal-session-manager';
import { spawn, type IPty } from 'node-pty';
import { logger } from './logger';

it.runIf(process.platform === 'win32').each(['input', 'output'] as const)(
  'contains an injected native %s pipe failure without killing another window terminal', async (pipe) => {
    const spawned: IPty[] = [];
    const settings = { get: () => ({
      agents: [{ id: 'shell', label: 'Shell', command: '' }],
      advanced: { activeIdleThresholdSeconds: 2 }, appearance: { theme: 'rose-pine' },
    }) } as unknown as SettingsManager;
    const spawnFn: typeof spawn = (...args) => { const pty = spawn(...args); spawned.push(pty); return pty; };
    const first = new TerminalSessionManager(settings, { windowId: 61, spawnFn });
    const second = new TerminalSessionManager(settings, { windowId: 62, spawnFn });
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const input = { docPath: null, agentId: 'shell', projectRoot: process.cwd(), projectGeneration: 1, cols: 80, rows: 24 };
    try {
      const affected = first.createSession(input);
      const survivor = second.createSession(input);
      const native = spawned[0] as IPty & {
        _isReady: boolean;
        emit(name: string, error: Error): boolean;
        _agent: { inSocket: { emit(name: string, error: Error): boolean } };
      };
      await vi.waitFor(() => expect(native._isReady).toBe(true), { timeout: 12_000 });
      const failure = Object.assign(new Error(`injected ${pipe} failure`), { code: pipe === 'input' ? 'EPIPE' : 'EPROTO' });
      expect(() => (pipe === 'input' ? native._agent.inSocket : native).emit('error', failure)).not.toThrow();
      await vi.waitFor(() => expect(first.get(affected.id)?.state).toBe('exited'), { timeout: 8000 });
      expect(errorLog).toHaveBeenCalledWith('session', expect.stringContaining(affected.id), failure);
      expect(second.get(survivor.id)?.pid).toBe(survivor.pid);
      expect(() => process.kill(survivor.pid, 0)).not.toThrow();
      expect(second.sendInput(survivor.id, Buffer.from('\r').toString('base64')).accepted).toBe(true);
    } finally { await Promise.all([first.shutdown(), second.shutdown()]); errorLog.mockRestore(); }
  }, 25_000,
);

it.runIf(process.platform === 'win32')('closes a native ConPTY shell and its attached child without taskkill', async () => {
  const treeKill = vi.fn();
  const manager = new TerminalSessionManager({ get: () => ({
    agents: [{ id: 'shell', label: 'Shell', command: '' }],
    advanced: { activeIdleThresholdSeconds: 2 }, appearance: { theme: 'rose-pine' },
  }) } as unknown as SettingsManager, { processTreeKillFn: treeKill });
  let childPid: number | undefined;
  const isAlive = (pid: number): boolean => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  try {
    const session = manager.createSession({
      docPath: null, agentId: 'shell', projectRoot: process.cwd(), projectGeneration: 1, cols: 120, rows: 25,
    });
    // Split the marker so the echoed command cannot be mistaken for child output.
    const script = "console.log('CHILD' + '_PID=' + process.pid); setInterval(() => {}, 1000)";
    const command = session.shellKind === 'cmd'
      ? `"${process.execPath}" -e "${script}"\r`
      : `& '${process.execPath.replaceAll("'", "''")}' -e "${script}"\r`;
    manager.sendInput(session.id, Buffer.from(command).toString('base64'));
    await vi.waitFor(async () => {
      const replay = await manager.prepareReplay(session.id, 120, 25);
      const match = Buffer.from(replay.data, 'base64').toString().match(/CHILD_PID=(\d+)/);
      expect(match).not.toBeNull();
      childPid = Number(match![1]);
    }, { timeout: 12000, interval: 150 });
    await manager.closeSession(session.id);
    await vi.waitFor(() => {
      expect(isAlive(session.pid)).toBe(false);
      expect(isAlive(childPid!)).toBe(false);
    }, { timeout: 8000 });
    expect(treeKill).not.toHaveBeenCalled();
    expect(manager.list()).toEqual([]);
  } finally {
    await manager.shutdown();
    if (childPid && isAlive(childPid)) process.kill(childPid);
  }
}, 28000);

it.runIf(process.platform === 'win32')('restores the same native shell after a detached write and retains its exit', async () => {
  const manager = new TerminalSessionManager({ get: () => ({
    agents: [{ id: 'shell', label: 'Shell', command: '' }],
    advanced: { activeIdleThresholdSeconds: 2 }, appearance: { theme: 'rose-pine' },
  }) } as unknown as SettingsManager);
  try {
    const session = manager.createSession({
      docPath: null, agentId: 'shell', projectRoot: process.cwd(), projectGeneration: 1, cols: 90, rows: 25,
    });
    const write = (text: string) => manager.sendInput(session.id, Buffer.from(text + '\r').toString('base64'));
    manager.attachOutput(session.id, 'first');
    expect(manager.resize(session.id, 100, 30).accepted).toBe(true);
    manager.detachOutput('first');
    const command = session.shellKind === 'cmd' ? 'echo IRIS_^RESTORED' : "Write-Output ('IRIS_' + 'RESTORED')";
    expect(write(command).accepted).toBe(true);
    manager.attachOutput(session.id, 'restored');
    await vi.waitFor(async () => {
      const replay = await manager.prepareReplay(session.id, 100, 30);
      expect(Buffer.from(replay.data, 'base64').toString()).toContain('IRIS_RESTORED');
    }, { timeout: 12000, interval: 150 });
    expect(manager.get(session.id)?.pid).toBe(session.pid);
    expect(write('exit 17').accepted).toBe(true);
    await vi.waitFor(() => expect(manager.get(session.id)).toMatchObject({ state: 'exited', exitCode: 17 }), { timeout: 8000 });
    expect(write('a')).toMatchObject({ accepted: false, reason: 'pty-exited' });
  } finally { await manager.shutdown(); }
}, 28000);

it.runIf(process.platform === 'darwin')('round-trips UTF-8 through a resized macOS login PTY and restores detached output', async () => {
  const manager = new TerminalSessionManager({ get: () => ({
    agents: [{ id: 'shell', label: 'Shell', command: '' }],
    advanced: { activeIdleThresholdSeconds: 2 }, appearance: { theme: 'rose-pine' },
  }) } as unknown as SettingsManager, {
    spawnEnv: () => ({ HOME: process.env.HOME, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8',
      ZDOTDIR: '/var/empty', HISTFILE: '/dev/null' }),
  });
  try {
    const session = manager.createSession({
      docPath: null, agentId: 'shell', projectRoot: process.cwd(), projectGeneration: 1, cols: 80, rows: 24,
    });
    const send = (command: string) => manager.sendInput(session.id, Buffer.from(command + '\r').toString('base64'));
    manager.attachOutput(session.id, 'first');
    expect(manager.resize(session.id, 96, 32).accepted).toBe(true);
    manager.detachOutput('first');
    expect(send("printf '中文%s ' '终端'; stty size").accepted).toBe(true);
    manager.attachOutput(session.id, 'second');
    await vi.waitFor(async () => {
      const replay = await manager.prepareReplay(session.id, 96, 32);
      expect(Buffer.from(replay.data, 'base64').toString()).toContain('中文终端 32 96');
    }, { timeout: 8000 });
    expect(send('exit 17').accepted).toBe(true);
    await vi.waitFor(() => expect(manager.get(session.id)).toMatchObject({ state: 'exited', exitCode: 17 }), { timeout: 5000 });
  } finally { await manager.shutdown(); }
}, 20000);
