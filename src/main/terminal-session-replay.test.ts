import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import xtermHeadless from '@xterm/headless';
import type { SettingsManager } from './settings-manager';
import type { SessionOutputPayload, SessionReplaySnapshot } from '@shared/types';
import { applyXtermSnapshotState } from '@shared/terminal/xterm-snapshot-state';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
import { TerminalSessionManager } from './terminal-session-manager';
import { TerminalMirror } from './terminal/terminal-mirror';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function fixture(cols = 20, rows = 5) {
  let output!: (data: string) => void;
  const exits = new Set<(event: { exitCode: number }) => void>();
  const pty = {
    pid: 4242, write: vi.fn(), resize: vi.fn(), pause() {}, resume() {},
    onData: (callback: typeof output) => { output = callback; return { dispose() {} }; },
    onExit: (callback: (event: { exitCode: number }) => void) => { exits.add(callback); return { dispose: () => exits.delete(callback) }; },
    kill: () => { for (const callback of [...exits]) callback({ exitCode: 0 }); },
  } as unknown as IPty;
  const manager = new TerminalSessionManager({ get: () => ({
    agents: [{ id: 'shell', label: 'Shell', command: '' }],
    appearance: { theme: 'rose-pine' }, advanced: { activeIdleThresholdSeconds: 2 },
  }) } as unknown as SettingsManager, { spawnFn: () => pty, processTreeKillFn: null, ptyExitWaitMs: 100 });
  const session = manager.createSession({ docPath: null, agentId: 'shell', projectRoot: process.cwd(), projectGeneration: 1, cols, rows });
  const delivered: SessionOutputPayload[] = [];
  manager.on('sessionOutput', (payload) => delivered.push(payload));
  return { manager, session, pty, delivered, output: (data: string) => output(data) };
}

const write = (term: InstanceType<typeof xtermHeadless.Terminal>, data: string | Uint8Array) =>
  new Promise<void>((resolve) => term.write(data, resolve));

async function restore(term: InstanceType<typeof xtermHeadless.Terminal>, replay: SessionReplaySnapshot): Promise<void> {
  await write(term, Buffer.from(replay.data, 'base64'));
  applyXtermSnapshotState(term, replay.continuationState!);
  if (replay.parserTail) await write(term, replay.parserTail);
}

describe('project terminal checkpoints', () => {
  it('retains every history line across a transient two-column mount and the settled fit', async () => {
    const f = fixture(56, 52);
    const lines = Array.from({ length: 1400 }, (_, i) => String(i + 1).padStart(4, '0') + 'x'.repeat(105));
    try {
      f.output(lines.join('\r\n'));
      f.manager.attachOutput(f.session.id, 'mounted');
      for (const cols of [2, 57]) {
        const replay = await f.manager.prepareReplay(f.session.id, cols, 52, 'mounted');
        expect(replay.cols).toBe(cols === 2 ? 56 : 57);
        const ansi = Buffer.from(replay.data, 'base64').toString();
        expect(ansi.match(/\d{4}x{3}/g)).toEqual(lines.map(line => line.slice(0, 7)));
      }
      expect(f.pty.resize).not.toHaveBeenCalledWith(2, 52);
    } finally { await f.manager.shutdown(); }
  });

  it('sees an unparsed alternate-screen transition before choosing the same-size resize', async () => {
    const f = fixture();
    try {
      f.output('\x1b[?1049hTUI');
      const replay = await f.manager.prepareReplay(f.session.id, 20, 5);
      expect(replay.continuationState?.activeBuffer).toBe('alternate');
      expect(vi.mocked(f.pty.resize).mock.calls).toEqual([[20, 6], [20, 5]]);
    } finally { await f.manager.shutdown(); }
  });

  it.each([1, 8])('skips %i queued stale attachments without resizing and still serves the latest view', async count => {
    const f = fixture();
    const snapshot = TerminalMirror.prototype.snapshot;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const spy = vi.spyOn(TerminalMirror.prototype, 'snapshot').mockImplementationOnce(async function (this: TerminalMirror, ...args) {
      await gate;
      return snapshot.apply(this, args);
    });
    try {
      f.manager.attachOutput(f.session.id, 'old');
      const first = f.manager.prepareReplay(f.session.id, 20, 5, 'old');
      const rejectedFirst = expect(first).rejects.toThrow('no longer current');
      await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
      const rejectedQueued = Array.from({ length: count }, () =>
        expect(f.manager.prepareReplay(f.session.id, 30, 6, 'old')).rejects.toThrow('no longer current'));
      f.manager.detachOutput('old');
      f.manager.attachOutput(f.session.id, 'latest');
      const latest = f.manager.prepareReplay(f.session.id, 40, 10, 'latest');
      release();
      await Promise.all([rejectedFirst, ...rejectedQueued]);
      await expect(latest).resolves.toMatchObject({ cols: 40, rows: 10 });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(f.pty.resize).toHaveBeenCalledTimes(2);
      expect(f.pty.resize).toHaveBeenNthCalledWith(1, 20, 5);
      expect(f.pty.resize).toHaveBeenNthCalledWith(2, 40, 10);
    } finally { release(); await f.manager.shutdown(); }
  });

  it.each(['detach', 'detach-all', 'other-session'])('rejects replay after %s before any resize or snapshot', async kind => {
    const f = fixture();
    const snapshot = vi.spyOn(TerminalMirror.prototype, 'snapshot');
    try {
      f.manager.attachOutput(f.session.id, 'view');
      if (kind === 'detach') f.manager.detachOutput('view');
      else if (kind === 'detach-all') f.manager.detachAllOutputs();
      else {
        const other = f.manager.createSession({ docPath: null, agentId: 'shell', projectRoot: process.cwd(), projectGeneration: 1, cols: 20, rows: 5 });
        f.manager.attachOutput(other.id, 'other');
      }
      await expect(f.manager.prepareReplay(f.session.id, 30, 6, 'view')).rejects.toThrow('no longer current');
      expect(f.pty.resize).not.toHaveBeenCalled();
      expect(snapshot).not.toHaveBeenCalled();
    } finally { await f.manager.shutdown(); }
  });

  it('restores the target size before abandoning an in-flight alternate-screen nudge', async () => {
    const f = fixture();
    try {
      f.output('\x1b[?1049hTUI');
      // The first checkpoint drains the alternate-buffer entry from the parser.
      await f.manager.prepareReplay(f.session.id, 20, 5);
      vi.useFakeTimers();
      vi.mocked(f.pty.resize).mockClear();
      const serialize = vi.spyOn(TerminalMirror.prototype, 'serialize');
      f.manager.attachOutput(f.session.id, 'old');
      const stale = f.manager.prepareReplay(f.session.id, 20, 5, 'old');
      const rejected = expect(stale).rejects.toThrow('no longer current');
      await vi.advanceTimersByTimeAsync(0);
      expect(f.pty.resize).toHaveBeenCalledExactlyOnceWith(20, 6);
      f.manager.attachOutput(f.session.id, 'latest');
      const latest = f.manager.prepareReplay(f.session.id, 40, 10, 'latest');
      await vi.advanceTimersByTimeAsync(1100);
      await rejected;
      await expect(latest).resolves.toMatchObject({ cols: 40, rows: 10 });
      expect(f.pty.resize).toHaveBeenNthCalledWith(2, 20, 5);
      expect(f.pty.resize).toHaveBeenNthCalledWith(3, 40, 10);
      expect(serialize).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); await f.manager.shutdown(); }
  });

  it('does not duplicate output arriving after the checkpoint fence', async () => {
    const f = fixture();
    const restored = new xtermHeadless.Terminal({ cols: 20, rows: 5, allowProposedApi: true });
    try {
      f.manager.attachOutput(f.session.id, 'view');
      f.output('A');
      const snapshot = TerminalMirror.prototype.snapshot;
      vi.spyOn(TerminalMirror.prototype, 'snapshot').mockImplementationOnce(function (this: TerminalMirror, ...args) {
        const pending = snapshot.apply(this, args);
        f.output('B');
        return pending;
      });
      const replay = await f.manager.prepareReplay(f.session.id, 20, 5);
      expect(replay.lastSeq).toBe(0);
      await vi.waitFor(() => expect(f.delivered.some((item) => item.seq === 1)).toBe(true));
      await restore(restored, replay);
      for (const payload of f.delivered.filter((item) => item.seq > replay.lastSeq)) {
        await write(restored, Buffer.from(payload.data, 'base64'));
      }
      expect(restored.buffer.active.getLine(0)?.translateToString(true)).toBe('AB');
    } finally { restored.dispose(); await f.manager.shutdown(); }
  });

  it('carries a fragmented mouse-mode prefix across a detached snapshot', async () => {
    const f = fixture();
    const restored = new xtermHeadless.Terminal({ cols: 20, rows: 5, allowProposedApi: true });
    const replies: string[] = [];
    restored.onData((data) => replies.push(data));
    try {
      f.output('\x1b[?1003hhello\x1b[?100');
      const replay = await f.manager.prepareReplay(f.session.id, 20, 5);
      expect(replay.parserTail).toBe('\x1b[?100');
      await restore(restored, replay);
      await write(restored, '6h!\x1b[?1006$p');
      expect(restored.buffer.active.getLine(0)?.translateToString(true)).toBe('hello!');
      expect(restored.modes.mouseTrackingMode).toBe('any');
      expect(replies).toEqual(['\x1b[?1006;1$y']);
    } finally { restored.dispose(); await f.manager.shutdown(); }
  });

  it('answers hidden and attached queries once regardless of replay or ACK', async () => {
    const f = fixture();
    try {
      f.output('hello\x1b[6n');
      await f.manager.prepareReplay(f.session.id, 20, 5);
      expect(f.pty.write).toHaveBeenCalledExactlyOnceWith('\x1b[1;6R');
      f.manager.attachOutput(f.session.id, 'view');
      f.output('\x1b[6n');
      await f.manager.prepareReplay(f.session.id, 20, 5);
      expect(f.pty.write).toHaveBeenCalledTimes(2);
      await f.manager.prepareReplay(f.session.id, 20, 5);
      expect(f.pty.write).toHaveBeenCalledTimes(2);
    } finally { await f.manager.shutdown(); }
  });
});
