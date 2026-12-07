// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TerminalMirror } from '../../main/terminal/terminal-mirror';
import { BrowserXtermAdapter } from './xterm-adapter';
import { TerminalReplayController } from './replay-controller';
import { TerminalSessionRuntime } from './terminal-runtime';
import { TerminalViewportController } from './viewport-controller';
import type { TerminalTransport } from './terminal-transport';
import type { SessionReplaySnapshot } from '@shared/types';
import { captureXtermSnapshotState } from '@shared/terminal/xterm-snapshot-state';
import xtermHeadless from '@xterm/headless';

vi.hoisted(() => { HTMLCanvasElement.prototype.getContext = () => null; });
afterEach(() => vi.unstubAllGlobals());

describe('browser replay continuation', () => {
  it('replaces colored blank history during resync and retains normal clear-screen history afterwards', async () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
    const adapter = new BrowserXtermAdapter({ fontFamily: 'monospace', fontSize: 13, lineHeight: 1.2,
      themeId: undefined, renderer: 'dom', windowsBuild: null, openLink() {} });
    const term = adapter.terminal;
    term.resize(22, 8);
    term.options.scrollback = 100;
    const reference = new xtermHeadless.Terminal({ cols: 22, rows: 8, scrollback: 100,
      scrollOnEraseInDisplay: true, allowProposedApi: true });
    const mirror = new TerminalMirror(22, 8, 100);
    const runtime = new TerminalSessionRuntime('test', { root: 'C:/project', generation: 1 });
    runtime.transition({ type: 'ATTACH' });
    const viewport = new TerminalViewportController({ fit: () => true }, 150);
    let sequence = 0;
    const transport = {
      attach: async () => undefined,
      acknowledge: async () => undefined,
      requestReplay: async (): Promise<SessionReplaySnapshot> => {
        const lastSeq = sequence;
        const snapshot = await mirror.snapshot(100, 1000);
        return { ...snapshot, data: Buffer.from(snapshot.data).toString('base64'), lastSeq, cols: 22, rows: 8 };
      },
    } as unknown as TerminalTransport;
    const warn = vi.fn();
    const syncDuringReset: boolean[] = [];
    const controller = new TerminalReplayController(runtime, transport, {
      get cols() { return term.cols; }, get rows() { return term.rows; },
      resize: (cols, rows) => term.resize(cols, rows),
      write: (data, done) => term.write(data, done),
      scrollToBottom: () => term.scrollToBottom(),
      beginSynchronizedReplay: () => {
        adapter.beginSynchronizedReplay();
        term.write('', () => syncDuringReset.push(term.modes.synchronizedOutputMode));
      },
      endSynchronizedReplay: (done) => adapter.endSynchronizedReplay(done),
      restoreState: (state) => adapter.restoreState(state),
    }, viewport, { chunkBytes: 16, timeoutMs: 1000, reveal() {}, warn });
    const screen = (terminal: typeof term | typeof reference) => {
      const buffer = terminal.buffer.active;
      return Array.from({ length: buffer.length }, (_, row) => {
        const line = buffer.getLine(row)!;
        return {
          wrapped: line.isWrapped,
          cells: Array.from({ length: terminal.cols }, (_, col) => {
            const cell = line.getCell(col)!;
            return [cell.getChars(), cell.getWidth(), cell.getFgColorMode(), cell.getFgColor(),
              cell.getBgColorMode(), cell.getBgColor(), cell.isBold(), cell.isItalic(), cell.isUnderline()];
          }),
        };
      });
    };
    const fence = () => Promise.all([
      new Promise<void>((done) => term.write('', done)),
      new Promise<void>((done) => reference.write('', done)),
      mirror.fence(1000),
    ]);
    const output = (data: string): void => {
      mirror.write(data);
      reference.write(data);
      controller.onOutput({ scope: runtime.scope, sessionId: 'test', seq: ++sequence,
        data: Buffer.from(data).toString('base64') });
    };
    try {
      await controller.start();
      // A text row above a colored blank row: ED 2 with scrollOnEraseInDisplay
      // only scrolls past the text, leaving the colored blank in the viewport.
      output('A\x1b[48;5;127m\x1b[3;1H\x1b[1L\x1b[8;22H');
      await fence();
      controller.freezeHistory();
      const frozen = screen(term);
      // Background output moves a default blank row into retained history,
      // where sparse snapshot repairs intentionally do not rewrite it.
      output('x'.repeat(25));
      await fence();
      expect(screen(term)).toEqual(frozen);
      await controller.resumeFromHistory();
      await fence();
      expect(term.buffer.normal.getLine(1)?.getCell(0)?.getBgColor()).toBe(-1);
      expect(screen(term)).toEqual(screen(reference));
      expect(syncDuringReset).toEqual([true]);
      expect(term.modes.synchronizedOutputMode).toBe(false);
      expect(runtime.state.phase).toBe('live');

      output('\x1b[0m\r\nafter-replay');
      await fence();
      expect(screen(term)).toEqual(screen(reference));
      const historyBeforeClear = term.buffer.normal.baseY;
      output('\x1b[2J');
      await fence();
      expect(term.options.scrollOnEraseInDisplay).toBe(true);
      expect(term.buffer.normal.baseY).toBeGreaterThan(historyBeforeClear);
      expect(screen(term)).toEqual(screen(reference));
      expect(Array.from({ length: term.buffer.normal.baseY }, (_, row) =>
        term.buffer.normal.getLine(row)?.translateToString(true)).join('\n')).toContain('after-replay');
      expect(warn).not.toHaveBeenCalled();
    } finally { runtime.dispose(); viewport.dispose(); mirror.dispose(); reference.dispose(); adapter.dispose(); }
  });

  it.each([
    ['mouse CSI', '\x1b[?1003hhello\x1b[?100', '6h!'],
    ['title OSC', 'hello\x1b]0;ti', 'tle\x07!'],
    ['DEC charset', '\x1b(0lq', 'qk'],
    ['saved cursor', '\x1b[4;7H\x1b7\x1b[2;2Hstatus', '\x1b8!'],
    ['restricted scrolling', '\x1b[2;5r\x1b[4;7Hstatus', '!'],
    ['UTF-16 decoder', 'hello\ud83d', '\ude00!'],
  ])('restores %s after host sync controls, before queued live output', async (_name, prefix, suffix) => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
    const adapter = new BrowserXtermAdapter({ fontFamily: 'monospace', fontSize: 13, lineHeight: 1.2, themeId: undefined, renderer: 'dom', windowsBuild: null, openLink() {} });
    const term = adapter.terminal;
    const mirror = new TerminalMirror(term.cols, term.rows, 100);
    const runtime = new TerminalSessionRuntime('test', { root: 'C:/project', generation: 1 });
    runtime.transition({ type: 'ATTACH' });
    let sequence = 0;
    let afterSnapshot: (() => void) | undefined;
    const transport = {
      attach: async () => undefined,
      acknowledge: async () => undefined,
      requestReplay: async (): Promise<SessionReplaySnapshot> => {
        const snapshot = await mirror.snapshot(100, 1000);
        afterSnapshot?.();
        return { ...snapshot, data: Buffer.from(snapshot.data).toString('base64'), lastSeq: sequence, cols: term.cols, rows: term.rows };
      },
    } as unknown as TerminalTransport;
    const viewport = new TerminalViewportController({ fit: () => true }, 150);
    const controller = new TerminalReplayController(runtime, transport, {
      get cols() { return term.cols; }, get rows() { return term.rows; },
      resize: (cols, rows) => term.resize(cols, rows),
      write: (data, done) => term.write(data, done),
      scrollToBottom: () => term.scrollToBottom(),
      beginSynchronizedReplay: () => adapter.beginSynchronizedReplay(),
      endSynchronizedReplay: (done) => adapter.endSynchronizedReplay(done),
      restoreState: (state) => adapter.restoreState(state),
    }, viewport, { chunkBytes: 16, timeoutMs: 1000, reveal() {}, warn: (message, error) => { throw new Error(`${message}: ${String(error)}`); } });
    try {
      await controller.start();
      controller.freezeHistory();
      mirror.write(prefix);
      sequence = 1;
      afterSnapshot = () => {
        mirror.write(suffix);
        // A real PTY supplies complete UTF-8. The split UTF-16 case instead
        // checks the snapshot tail transport, then feeds the low surrogate.
        if (_name !== 'UTF-16 decoder') controller.onOutput({ scope: runtime.scope, sessionId: 'test', data: Buffer.from(suffix).toString('base64'), seq: 2 });
      };
      await controller.resumeFromHistory();
      if (_name === 'UTF-16 decoder') term.write(suffix);
      await new Promise<void>((done) => term.write(new Uint8Array(0), done));
      const expected = await mirror.snapshot(100, 1000);
      // Cursor initialization also belongs to browser focus/keyboard activity;
      // it is intentionally retained independently of the headless mirror.
      const { isCursorInitialized: _browserCursor, ...browserState } = captureXtermSnapshotState(term);
      const { isCursorInitialized: _mirrorCursor, ...mirrorState } = expected.continuationState;
      expect(browserState).toEqual(mirrorState);
      const screen = Array.from({ length: term.rows }, (_, row) => term.buffer.active.getLine(term.buffer.active.baseY + row)?.translateToString(true) ?? '').join('\n').replace(/\n+$/, '');
      expect(screen).toBe(mirror.plainText(100));
      expect(runtime.state.phase).toBe('live');
    } finally { runtime.dispose(); viewport.dispose(); mirror.dispose(); adapter.dispose(); }
  });
});
