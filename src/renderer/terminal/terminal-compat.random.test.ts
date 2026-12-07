// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import xtermHeadless from '@xterm/headless';
import { TerminalMirror } from '../../main/terminal/terminal-mirror';
import { BrowserXtermAdapter } from './xterm-adapter';
import { TerminalReplayController } from './replay-controller';
import { TerminalSessionRuntime } from './terminal-runtime';
import { TerminalViewportController } from './viewport-controller';
import type { TerminalTransport } from './terminal-transport';
import type { SessionReplaySnapshot } from '@shared/types';
import { captureXtermSnapshotState } from '@shared/terminal/xterm-snapshot-state';

// This runs the installed browser parser and Iris replay code. It deliberately
// does not claim DOM, WebGL or native IME coverage (there is no opened canvas).
vi.hoisted(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => null });
});
afterEach(() => vi.unstubAllGlobals());

function integerEnvironment(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be an integer in ${min}..${max}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer in ${min}..${max}`);
  return value;
}

const seed = integerEnvironment('IRIS_TERMINAL_SEED', 20261206, 0, 0xffffffff);
const cases = integerEnvironment('IRIS_TERMINAL_CASES', 12, 1, 1000);

function randomFor(value: number): (max: number) => number {
  let state = value >>> 0;
  return (max) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % max;
  };
}

type ReadableTerminal = Pick<InstanceType<typeof xtermHeadless.Terminal>, 'buffer' | 'cols' | 'rows'>;

function screen(terminal: ReadableTerminal) {
  const buffer = terminal.buffer.active;
  return {
    type: buffer.type,
    cursor: [buffer.cursorX, buffer.cursorY],
    lines: Array.from({ length: buffer.length }, (_, row) => {
      const line = buffer.getLine(row)!;
      return {
        wrapped: line.isWrapped,
        cells: Array.from({ length: terminal.cols }, (_, col) => {
          const cell = line.getCell(col)!;
          return [cell.getChars(), cell.getWidth(), cell.getFgColorMode(), cell.getFgColor(),
            cell.getBgColorMode(), cell.getBgColor(), Boolean(cell.isBold()), Boolean(cell.isDim()), Boolean(cell.isItalic()),
            Boolean(cell.isUnderline()), Boolean(cell.isInverse()), Boolean(cell.isInvisible()), Boolean(cell.isStrikethrough())];
        }),
      };
    }),
  };
}

function command(random: (max: number) => number, cols: number, rows: number): string {
  const corpus = [
    'hello', '中文かな', '🙂e\u0301', '\r\nnext\r\n', 'x'.repeat(cols + 3), '\tT',
    '\x1b[0m', '\x1b[1;3;4;31;44m', '\x1b[38;2;12;123;231m', '\x1b[48;5;127m',
    `\x1b[${1 + random(rows)};${1 + random(cols)}H`, '\x1b[2K', '\x1b[1J',
    '\x1b7', '\x1b8', '\x1b[?1049h', '\x1b[?1049l',
    `\x1b[2;${rows - 1}r`, '\x1b[r', '\x1b[?6h', '\x1b[?6l',
    '\x1b[?7l', '\x1b[?7h', '\x1b[?25l', '\x1b[?25h',
    '\x1b[?1003h\x1b[?1006h', '\x1b[?1003l\x1b[?1006l', '\x1b[?2004h',
    '\x1b(0lqqk\x1b(B', '\x1b]0;random-title\x07',
    '\x1b]8;id=random;https://example.com\x1b\\link\x1b]8;;\x1b\\',
    '\x1b[2@', '\x1b[2P', '\x1b[1L', '\x1b[1M', '\x1b[4h', '\x1b[4l',
  ];
  return corpus[random(corpus.length)]!;
}

describe('seeded terminal compatibility: continuous output versus replay', () => {
  for (let caseIndex = 0; caseIndex < cases; caseIndex++) {
    const caseSeed = (seed + Math.imul(caseIndex, 0x9e3779b9)) >>> 0;
    it(`seed=${seed} case=${caseIndex} derived=${caseSeed}`, async () => {
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
      const random = randomFor(caseSeed);
      let cols = 20 + random(21);
      let rows = 6 + random(7);
      const adapter = new BrowserXtermAdapter({ fontFamily: 'monospace', fontSize: 13, lineHeight: 1.2,
        themeId: undefined, renderer: 'dom', windowsBuild: null, openLink() {} });
      const browser = adapter.terminal;
      browser.options.scrollback = 100;
      browser.resize(cols, rows);
      const reference = new xtermHeadless.Terminal({ cols, rows, scrollback: 100, scrollOnEraseInDisplay: true, allowProposedApi: true });
      const mirror = new TerminalMirror(cols, rows, 100);
      const runtime = new TerminalSessionRuntime('random-test', { root: 'C:/random-test', generation: 1 });
      runtime.transition({ type: 'ATTACH' });
      const viewport = new TerminalViewportController({ fit: () => true }, 150);
      let seq = 0;
      let queuedSuffix = '';
      let lastPayload: Parameters<TerminalReplayController['onOutput']>[0] | undefined;
      const trace: unknown[] = [{ size: [cols, rows] }];
      const warnings: string[] = [];
      const transport = {
        attach: async () => undefined,
        detach: async () => undefined,
        acknowledge: async () => undefined,
        requestReplay: async (): Promise<SessionReplaySnapshot> => {
          const lastSeq = seq;
          const snapshot = await mirror.snapshot(100, 2000);
          // Deliver stale output and fresh output while the replay queue is held.
          if (lastPayload) controller.onOutput(lastPayload);
          if (queuedSuffix) {
            deliver(queuedSuffix);
            queuedSuffix = '';
          }
          return { ...snapshot, data: Buffer.from(snapshot.data).toString('base64'), lastSeq, cols, rows };
        },
      } as unknown as TerminalTransport;
      const controller = new TerminalReplayController(runtime, transport, {
        get cols() { return browser.cols; }, get rows() { return browser.rows; },
        resize: (cols, rows) => browser.resize(cols, rows),
        write: (data, done) => browser.write(data, done),
        scrollToBottom: () => browser.scrollToBottom(),
        beginSynchronizedReplay: () => adapter.beginSynchronizedReplay(),
        endSynchronizedReplay: (done) => adapter.endSynchronizedReplay(done),
        restoreState: (state) => adapter.restoreState(state),
      }, viewport, { chunkBytes: 256 + random(1024), timeoutMs: 3000, reveal() {},
        warn: (message, error) => warnings.push(`${message}: ${String(error)}`) });

      function deliver(data: string): void {
        trace.push({ write: data });
        mirror.write(data);
        reference.write(data);
        lastPayload = { scope: runtime.scope, sessionId: runtime.sessionId, data: Buffer.from(data).toString('base64'), seq: ++seq };
        controller.onOutput(lastPayload);
      }
      async function fence(): Promise<void> {
        let mirrorCapped = false;
        await Promise.all([
          new Promise<void>((done) => browser.write(new Uint8Array(0), done)),
          new Promise<void>((done) => reference.write(new Uint8Array(0), done)),
          mirror.fence(2000, () => { mirrorCapped = true; }),
        ]);
        if (mirrorCapped) throw new Error('mirror fence timed out');
      }
      async function compare(): Promise<void> {
        await fence();
        expect(warnings).toEqual([]);
        expect(runtime.state.phase).toBe('live');
        const actual = screen(browser);
        const expected = screen(reference);
        expect(actual.type).toBe(expected.type);
        expect(actual.cursor).toEqual(expected.cursor);
        expect(actual.lines.length, 'buffer line count').toBe(expected.lines.length);
        for (let row = 0; row < expected.lines.length; row++) {
          expect(actual.lines[row]!.wrapped, `row ${row} wrap`).toBe(expected.lines[row]!.wrapped);
          for (let col = 0; col < cols; col++) {
            expect(actual.lines[row]!.cells[col], `row ${row} col ${col}`).toEqual(expected.lines[row]!.cells[col]);
          }
        }
        // Browser focus/ESC 8 can initialize the visible cursor independently
        // of the authoritative headless parser. All protocol modes, including
        // cursor hidden, still compare exactly.
        const { isCursorInitialized: _browserCursor, ...browserState } = captureXtermSnapshotState(browser);
        const { isCursorInitialized: _referenceCursor, ...referenceState } = captureXtermSnapshotState(reference);
        // Repair payload representation is an implementation choice; compare
        // semantic continuation registers here and buffer cells above.
        const semanticState = (state: typeof browserState) => {
          const { screenRepair: _normalScreen, lineRepairs: _normalRows, ...normal } = state.normal;
          const { screenRepair: _altScreen, lineRepairs: _altRows, ...alternate } = state.alternate;
          return { ...state, normal, alternate };
        };
        expect(semanticState(browserState)).toEqual(semanticState(referenceState));
      }

      try {
        await controller.start();
        for (let round = 0; round < 4; round++) {
          for (let step = 0; step < 10; step++) deliver(command(random, cols, rows));
          await compare();
          trace.push({ freeze: true });
          controller.freezeHistory();
          const frozen = screen(browser);
          for (let step = 0; step < 4; step++) deliver(command(random, cols, rows));
          await fence();
          expect(screen(browser)).toEqual(frozen);

          // Split only between code points: PTY output is decoded before the
          // main mirror, while ANSI sequences may end at any character.
          const output = Array.from(command(random, cols, rows) + command(random, cols, rows));
          const split = 1 + random(output.length - 1);
          deliver(output.slice(0, split).join(''));
          queuedSuffix = output.slice(split).join('');
          trace.push({ resume: true, queuedSuffix });
          await controller.resumeFromHistory();
          await compare();
          await fence();
          cols = 20 + random(21);
          rows = 6 + random(7);
          trace.push({ resize: [cols, rows] });
          reference.resize(cols, rows);
          mirror.resize(cols, rows);
          browser.resize(cols, rows);
          await compare();
        }
      } catch (error) {
        throw new Error(`Terminal random replay failed. Reproduce with IRIS_TERMINAL_SEED=${caseSeed} IRIS_TERMINAL_CASES=1; original seed=${seed}, case=${caseIndex}\nTRACE=${JSON.stringify(trace)}\n${String(error)}`, { cause: error });
      } finally {
        runtime.dispose(); viewport.dispose(); mirror.dispose(); reference.dispose(); adapter.dispose();
      }
    }, 30_000);
  }
});
