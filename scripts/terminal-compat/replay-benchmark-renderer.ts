// Component benchmark only: no live user PTY, app profile or project IPC.
import '@xterm/xterm/css/xterm.css';
import { BrowserXtermAdapter } from '../../src/renderer/terminal/xterm-adapter';
import { TerminalReplayController } from '../../src/renderer/terminal/replay-controller';
// Supplied by the runner from git show, with imports resolved against this tree.
// @ts-expect-error The baseline module exists only in the benchmark bundle.
import { TerminalReplayController as BaselineController } from 'baseline-replay-controller';
import { TerminalSessionRuntime } from '../../src/renderer/terminal/terminal-runtime';
import { TerminalViewportController } from '../../src/renderer/terminal/viewport-controller';
import type { TerminalTransport } from '../../src/renderer/terminal/terminal-transport';
import type { SessionReplaySnapshot } from '../../src/shared/types';
import { captureXtermSnapshotState } from '../../src/shared/terminal/xterm-snapshot-state';

function fingerprint(adapter: BrowserXtermAdapter): string {
  const terminal = adapter.terminal;
  // Hash every cell in both buffers, including scrollback and attributes. This
  // is outside the timing interval and catches boundary/continuation damage.
  let hash = 2166136261;
  const add = (value: string) => {
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  };
  for (const buffer of [terminal.buffer.normal, terminal.buffer.alternate]) {
    add(JSON.stringify([buffer.type, buffer.length, buffer.cursorX, buffer.cursorY, buffer.baseY]));
    for (let y = 0; y < buffer.length; y++) {
      const line = buffer.getLine(y)!;
      add(String(line.isWrapped));
      for (let x = 0; x < terminal.cols; x++) {
        const cell = line.getCell(x)!;
        add(JSON.stringify([cell.getChars(), cell.getWidth(), cell.getFgColorMode(), cell.getFgColor(),
          cell.getBgColorMode(), cell.getBgColor(), cell.isBold(), cell.isDim(), cell.isItalic(),
          cell.isUnderline(), cell.isInverse(), cell.isInvisible(), cell.isStrikethrough()]));
      }
    }
  }
  add(JSON.stringify(captureXtermSnapshotState(terminal)));
  return (hash >>> 0).toString(16);
}

async function run(serialized: string, count: number) {
  const snapshots = JSON.parse(serialized, (_key, value) => value?.$u32 ? new Uint32Array(value.$u32) : value) as Record<string, SessionReplaySnapshot>;
  const results = [];
  for (const renderer of ['dom', 'webgl'] as const) {
    for (const [name, snapshot] of Object.entries(snapshots)) {
      const values: Array<{ variant: string; trial: number; replayMs: number; parseMs: number; restoreMs: number; maxTimerGapMs: number }> = [];
      let expected: string | undefined;
      let fingerprintChecks = 0;
      let surface: unknown;
      for (let trial = -2; trial < count; trial++) {
        // Alternate order to reduce a systematic warm-cache/order bias.
        for (const variant of trial % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline']) {
          const host = document.createElement('div');
          host.style.cssText = 'width:1200px;height:650px;opacity:0';
          document.body.append(host);
          const adapter = new BrowserXtermAdapter({ fontFamily: 'Consolas,monospace', fontSize: 13,
            lineHeight: 1.2, themeId: 'rose-pine', renderer, windowsBuild: null, openLink() {} });
          const term = adapter.terminal;
          term.resize(snapshot.cols, snapshot.rows);
          adapter.open(host);
          const gl = (adapter as unknown as { webgl?: { _renderer?: { _gl?: WebGL2RenderingContext } } }).webgl?._renderer?._gl;
          const debug = gl?.getExtension('WEBGL_debug_renderer_info');
          surface = { actual: gl && !gl.isContextLost() ? 'webgl' : 'dom',
            gpu: debug && gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL) };
          if (renderer === 'webgl' && (!gl || gl.isContextLost())) throw new Error('Requested WebGL is unavailable');
          const runtime = new TerminalSessionRuntime('benchmark', { root: 'benchmark', generation: 1 });
          runtime.transition({ type: 'ATTACH' });
          const viewport = new TerminalViewportController({ fit: () => true }, 150);
          let resolveReveal!: () => void;
          const revealed = new Promise<void>(resolve => { resolveReveal = resolve; });
          const warnings: string[] = [];
          let parseMs = 0;
          let restoreMs = 0;
          let started = 0;
          const Controller: typeof TerminalReplayController = variant === 'baseline' ? BaselineController : TerminalReplayController;
          const controller = new Controller(runtime, {
            attach: async () => undefined, detach: async () => undefined,
            requestReplay: async () => snapshot, acknowledge: async () => undefined,
          } as unknown as TerminalTransport, {
            get cols() { return term.cols; }, get rows() { return term.rows; },
            resize: (cols: number, rows: number) => term.resize(cols, rows),
            write: (data, callback) => term.write(data, callback), scrollToBottom: () => term.scrollToBottom(),
            beginSynchronizedReplay: () => adapter.beginSynchronizedReplay(),
            endSynchronizedReplay: callback => adapter.endSynchronizedReplay(callback),
            restoreState: state => {
              const before = performance.now();
              parseMs = before - started;
              adapter.restoreState(state);
              restoreMs += performance.now() - before;
            },
          }, viewport, { chunkBytes: 16 * 1024, timeoutMs: 10000, reveal: resolveReveal,
            warn: (message, error) => warnings.push(`${message}: ${String(error)}`) });
          let lastTick = performance.now();
          let maxTimerGapMs = 0;
          const heartbeat = setInterval(() => {
            const now = performance.now();
            maxTimerGapMs = Math.max(maxTimerGapMs, now - lastTick);
            lastTick = now;
          }, 8);
          try {
            started = performance.now();
            await controller.start();
            await revealed;
            const replayMs = performance.now() - started;
            maxTimerGapMs = Math.max(maxTimerGapMs, performance.now() - lastTick);
            clearInterval(heartbeat);
            if (warnings.length || runtime.state.phase !== 'live') throw new Error(warnings.join('\n') || 'Replay is not live');
            // Exercise the partial CSI tail and normal/alternate exit after restore.
            controller.onOutput({ scope: runtime.scope, sessionId: runtime.sessionId, seq: 1,
              data: btoa('6h!\x1b[?1049l\r\nAFTER-REPLAY') });
            await new Promise<void>(resolve => term.write(new Uint8Array(0), resolve));
            if (trial < 0 || trial === count - 1) {
              const actual = fingerprint(adapter);
              if (expected !== undefined && actual !== expected) throw new Error(`${name}/${renderer}/${variant} cell/state fingerprint differs`);
              expected = actual;
              fingerprintChecks++;
            }
            if (trial >= 0) values.push({ variant, trial, replayMs, parseMs, restoreMs, maxTimerGapMs });
          } finally {
            clearInterval(heartbeat);
            runtime.dispose(); viewport.dispose(); adapter.dispose(); host.remove();
            // Hundreds of fixture mounts can hit Chromium's context limit
            // before GC runs. Release the fixture's GPU context outside timing.
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
          }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      }
      const summary = ['baseline', 'candidate'].map(variant => {
        const selected = values.filter(value => value.variant === variant);
        const quantile = (key: 'replayMs' | 'parseMs' | 'restoreMs' | 'maxTimerGapMs', p: number) =>
          selected.map(value => value[key]).sort((a, b) => a - b)[Math.ceil(selected.length * p) - 1];
        return { variant, count: selected.length, replayP50: quantile('replayMs', 0.5), replayP95: quantile('replayMs', 0.95),
          parseP50: quantile('parseMs', 0.5), restoreP50: quantile('restoreMs', 0.5), timerGapP95: quantile('maxTimerGapMs', 0.95) };
      });
      results.push({ name, renderer, surface, ansiBytes: atob(snapshot.data).length, fingerprint: expected, fingerprintChecks, summary, values });
      console.log(`[replay-benchmark] ${name}/${renderer}: ${JSON.stringify(summary)}`);
    }
  }
  return { userAgent: navigator.userAgent, results };
}

(window as unknown as { runReplayBenchmark: typeof run }).runReplayBenchmark = run;
