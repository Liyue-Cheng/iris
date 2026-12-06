// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import xtermHeadless from '@xterm/headless';
import { TerminalMirror } from '../../main/terminal/terminal-mirror';
import { applyXtermSnapshotState, captureXtermSnapshotState } from './xterm-snapshot-state';

// Exercise the real browser parser without claiming to exercise its renderer.
vi.hoisted(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => null });
});

function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve));
}

describe('xterm snapshot compatibility between headless and browser', () => {
  it.each([120, 240])('keeps ordinary colored and wrapped 5000-line histories compact at %s columns', async (cols) => {
    const mirror = new TerminalMirror(cols, 24, 5000);
    try {
      mirror.write(('\x1b[32m' + 'x'.repeat(cols + 20) + '\x1b[0m\r\n').repeat(5100));
      const snapshot = await mirror.snapshot(5000, 3000);
      expect(snapshot.continuationState.normal.screenRepair).toBeUndefined();
      expect(snapshot.continuationState.normal.lineRepairs).toBeUndefined();
    } finally { mirror.dispose(); }
  });

  it('matches alternate capacity after fitting an initially larger browser terminal', async () => {
    const mirror = new TerminalMirror(38, 9, 100);
    const terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    const source = new xtermHeadless.Terminal({ cols: 38, rows: 9, allowProposedApi: true });
    terminal.resize(38, 9);
    try {
      const snapshot = await mirror.snapshot(100, 1000);
      await write(terminal, snapshot.data);
      applyXtermSnapshotState(terminal, snapshot.continuationState);
      const data = '\x1b[?1049h' + 'next\r\n'.repeat(12);
      await write(terminal, data);
      await new Promise<void>((resolve) => source.write(data, resolve));
      expect(terminal.buffer.active.length).toBe(9);
      expect(terminal.buffer.active.length).toBe(source.buffer.active.length);
      for (let row = 0; row < 9; row++) {
        expect(terminal.buffer.active.getLine(row)!.translateToString()).toBe(source.buffer.active.getLine(row)!.translateToString());
      }
    } finally { terminal.dispose(); source.dispose(); mirror.dispose(); }
  });

  it('preserves no-id hyperlink groups and bounded marker counts through repeated replay', async () => {
    const mirror = new TerminalMirror(20, 6, 100);
    const terminal = new Terminal({ cols: 20, rows: 6, allowProposedApi: true });
    const link = '\x1b]8;;https://example.com\x1b\\';
    const closeLink = '\x1b]8;;\x1b\\';
    type LinkCore = { _core: {
      _bufferService: { buffers: { normal: { markers: unknown[]; lines: { get(index: number): { loadCell(index: number, cell: unknown): { extended: { urlId: number } } } } } } };
      _inputHandler: { _curAttrData: { extended: { clone(): unknown } } };
      _oscLinkService: { getLinkData(id: number): { uri: string } | undefined };
    } };
    const core = (terminal as unknown as LinkCore)._core;
    const idAt = (row: number, col: number) => core._bufferService.buffers.normal.lines.get(row).loadCell(col, {
      content: 0, fg: 0, bg: 0, combinedData: '', extended: core._inputHandler._curAttrData.extended.clone(),
    }).extended.urlId;
    try {
      // Adjacent groups share a URI but must remain separate; the final group
      // remains open so continuation must reuse the same ID after restoration.
      mirror.write(`${link}first${closeLink}${link}second${closeLink}\r\n${link}third`);
      for (let attempt = 0; attempt < 3; attempt++) {
        const snapshot = await mirror.snapshot(100, 1000);
        const repair = snapshot.continuationState.normal.lineRepairs!.lines[0]!.state;
        expect(repair.extended[0]).toBe(repair.extended[1]);
        expect(repair.extended[0]).not.toBe(repair.extended[5]);
        expect(Object.isFrozen(repair.extended[0])).toBe(true);
        const copy = structuredClone(snapshot.continuationState);
        const copiedRepair = copy.normal.lineRepairs!.lines[0]!.state;
        expect(copiedRepair.extended[0]).toBe(copiedRepair.extended[1]);
        expect(copiedRepair.extended[0]).not.toBe(repair.extended[0]);
        terminal.reset();
        await write(terminal, snapshot.data);
        applyXtermSnapshotState(terminal, copy);
        const first = idAt(0, 0);
        const second = idAt(0, 5);
        const third = idAt(1, 0);
        expect(first).not.toBe(second);
        expect(second).not.toBe(third);
        expect(Array.from({ length: 5 }, (_, col) => idAt(0, col))).toEqual(Array(5).fill(first));
        expect(Array.from({ length: 6 }, (_, col) => idAt(0, col + 5))).toEqual(Array(6).fill(second));
        expect(Array.from({ length: 5 }, (_, col) => idAt(1, col))).toEqual(Array(5).fill(third));
        expect(core._bufferService.buffers.normal.markers).toHaveLength(3);
        expect(captureXtermSnapshotState(terminal)).toEqual(snapshot.continuationState);
        await write(terminal, '!');
        expect(idAt(1, 5)).toBe(third);
        expect(core._oscLinkService.getLinkData(third)?.uri).toBe('https://example.com');
      }
    } finally { terminal.dispose(); mirror.dispose(); }
  });

  it('preserves alternate screen cells hidden to the right during shrink and later expansion', async () => {
    const mirror = new TerminalMirror(30, 6, 100);
    const terminal = new Terminal({ cols: 20, rows: 6, allowProposedApi: true });
    const source = new xtermHeadless.Terminal({ cols: 30, rows: 6, allowProposedApi: true });
    try {
      const data = '\x1b[?1049h\x1b[44m' + 'abcdefghijklmnopqrstuvwxyz1234';
      mirror.write(data);
      await new Promise<void>((resolve) => source.write(data, resolve));
      await mirror.snapshot(100, 1000);
      source.resize(20, 6);
      mirror.resize(20, 6);
      const snapshot = await mirror.snapshot(100, 1000);
      await write(terminal, snapshot.data);
      applyXtermSnapshotState(terminal, snapshot.continuationState);
      source.resize(30, 6);
      terminal.resize(30, 6);
      for (let col = 0; col < 30; col++) {
        const actual = terminal.buffer.active.getLine(0)!.getCell(col)!;
        const expected = source.buffer.active.getLine(0)!.getCell(col)!;
        expect([actual.getChars(), actual.getBgColor()]).toEqual([expected.getChars(), expected.getBgColor()]);
      }
    } finally { terminal.dispose(); source.dispose(); mirror.dispose(); }
  });

  it.each([
    ['mouse and partial CSI', '\x1b[?1003hhello\x1b[?100', '6h!'],
    ['origin and scroll region', '\x1b[2;5r\x1b[?6h\x1b[3;4Hstatus', '!'],
    ['saved cursor and attrs', '\x1b[31;44;1m\x1b[4;7H\x1b7\x1b[0m\x1b[2;2Hstatus', '\x1b8!'],
    ['sparse G3 designation', '\x1b+0\x1bo\x1b7lq\x1b+B', '\x1b8qk'],
    ['pending wrap', '12345678901234567890', '!'],
    ['standalone combining and soft wraps', '\x1b[31m\u0301' + 'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(4), '!'],
    ['alternate and normal registers', '\x1b[3;7Hnormal\x1b[?1049h\x1b[2;3H\x1b7alt', '\x1b8!\x1b[?1049l?'],
    ['alternate default cells after changed current attrs', '\x1b[?1049halt\x1b[38;2;1;2;3m', '!'],
    ['hyperlink continuation', '\x1b]8;id=test;https://example.com\x1b\\abc', '!'],
    ['alternate blank background', '\x1b[?1049h\x1b[3;4H\x1b[48;5;127m中文', '!'],
    ['hyperlink restores prior underline', '\x1b[4m\x1b]8;id=test;https://example.com\x1b\\abc', '\x1b]8;;\x1b\\!'],
    ['colored erased soft wrap', 'x'.repeat(24) + '\x1b[44m\x1b[1J', '\x1b[2;1H\x1b[2P!'],
  ])('restores %s into the installed browser xterm', async (_name, prefix, suffix) => {
    const mirror = new TerminalMirror(20, 6, 100);
    const terminal = new Terminal({ cols: 20, rows: 6, allowProposedApi: true });
    const source = new xtermHeadless.Terminal({ cols: 20, rows: 6, allowProposedApi: true });
    try {
      mirror.write(prefix);
      await new Promise<void>((resolve) => source.write(prefix, resolve));
      const snapshot = await mirror.snapshot(100, 1000);
      await write(terminal, snapshot.data + '\x1b[?2026l');
      applyXtermSnapshotState(terminal, structuredClone(snapshot.continuationState));
      await write(terminal, snapshot.parserTail + suffix);
      await new Promise<void>((resolve) => source.write(suffix, resolve));
      mirror.write(suffix);
      const continued = await mirror.snapshot(100, 1000);
      expect(captureXtermSnapshotState(terminal)).toEqual(continued.continuationState);
      for (let row = 0; row < terminal.rows; row++) {
        const actual = terminal.buffer.active.getLine(terminal.buffer.active.baseY + row)!;
        const expected = source.buffer.active.getLine(source.buffer.active.baseY + row)!;
        for (let col = 0; col < terminal.cols; col++) {
          const a = actual.getCell(col)!;
          const e = expected.getCell(col)!;
          expect([a.getChars(), a.getWidth(), a.getFgColor(), a.getBgColor()]).toEqual(
            [e.getChars(), e.getWidth(), e.getFgColor(), e.getBgColor()],
          );
        }
      }
    } finally { terminal.dispose(); source.dispose(); mirror.dispose(); }
  });
});
