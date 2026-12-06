import { expect, it } from 'vitest';
import type { IPty } from 'node-pty';
import type { SettingsManager } from '../settings-manager';
import { TerminalSessionManager } from '../terminal-session-manager';
import { TerminalMirror } from './terminal-mirror';

function boundedEnv(name: string, fallback: number, maximum: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > maximum || (name.endsWith('CASES') && Number(raw) < 1)) {
    throw new Error(`${name} must be an integer in ${name.endsWith('CASES') ? '1' : '0'}..${maximum}`);
  }
  return Number(raw);
}
const seed = boundedEnv('IRIS_TERMINAL_SEED', 20261206, 0xffffffff);
const cases = boundedEnv('IRIS_TERMINAL_CASES', 12, 1000);
function random(initial: number): () => number {
  let value = initial >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let next = Math.imul(value ^ (value >>> 15), 1 | value);
    next ^= next + Math.imul(next ^ (next >>> 7), 61 | next);
    return ((next ^ (next >>> 14)) >>> 0) / 0x100000000;
  };
}
function source(pid: number) {
  const output = new Set<(data: string) => void>();
  const exits = new Set<(event: { exitCode: number }) => void>();
  const pty = {
    pid, write() {}, resize() {}, pause() {}, resume() {},
    onData(callback: (data: string) => void) { output.add(callback); return { dispose: () => output.delete(callback) }; },
    onExit(callback: (event: { exitCode: number }) => void) { exits.add(callback); return { dispose: () => exits.delete(callback) }; },
    kill() { for (const callback of [...exits]) callback({ exitCode: 0 }); },
  } as unknown as IPty;
  return { pty, emit(text: string) { for (const callback of output) callback(text); } };
}

// The independent oracle is an append-only list owned by each session. It does
// not implement ANSI parsing, replay sequences, attachment, or batching rules.
it.each(Array.from({ length: cases }, (_, index) => index))('preserves independent histories through random session lifecycles (case %i)', async (caseIndex) => {
  const next = random((seed + Math.imul(caseIndex + 1, 0x9e3779b9)) >>> 0);
  const sources = Array.from({ length: 3 }, (_, index) => source(9000 + index));
  let spawnIndex = 0;
  const manager = new TerminalSessionManager({ get: () => ({
    agents: [{ id: 'shell', label: 'Shell', command: '' }],
    advanced: { activeIdleThresholdSeconds: 2 }, appearance: { theme: 'rose-pine' },
  }) } as unknown as SettingsManager, {
    spawnFn: () => sources[spawnIndex++]!.pty, processTreeKillFn: null, ptyExitWaitMs: 100,
  });
  const trace: string[] = [];
  const histories: string[][] = [[], [], []];
  let attached: { index: number; id: string } | null = null;
  const oldAttachments: string[] = [];
  const sessions = sources.map(() => manager.createSession({
    docPath: null, agentId: 'shell', projectRoot: process.cwd(), projectGeneration: 1, cols: 80, rows: 24,
  }));
  const dimensions = sessions.map(() => ({ cols: 80, rows: 24 }));
  manager.on('sessionOutput', (payload) => {
    expect(payload.sessionId).toBe(attached && sessions[attached.index]!.id);
    if (attached) manager.acknowledgeOutput(payload.sessionId, attached.id, payload.seq);
  });
  async function assertHistory(index: number) {
    const dims = dimensions[index]!;
    const snapshot = await manager.prepareReplay(sessions[index]!.id, dims.cols, dims.rows);
    const restored = new TerminalMirror(dims.cols, dims.rows, 5000);
    try {
      restored.write(Buffer.from(snapshot.data, 'base64').toString());
      await restored.fence(1000, () => { throw new Error('snapshot oracle drain timed out'); });
      const actual = restored.plainText(5000).split('\n').filter((line) => line.startsWith('SESSION_'));
      expect(actual).toEqual(histories[index]);
    } finally { restored.dispose(); }
  }
  try {
    for (let step = 0; step < 80; step++) {
      const index = Math.floor(next() * 3);
      const action = Math.floor(next() * 7);
      trace.push(`${step}:${action}:${index}`);
      if (action <= 1) {
        const line = `SESSION_${index}:ROW_${histories[index]!.length}:中文é😀`;
        histories[index]!.push(line);
        sources[index]!.emit(`${line}\r\n`);
      } else if (action === 2) {
        if (attached) oldAttachments.push(attached.id);
        attached = { index, id: `attachment-${step}` };
        expect(manager.attachOutput(sessions[index]!.id, attached.id)).toBe(true);
      } else if (action === 3) {
        if (attached) oldAttachments.push(attached.id);
        manager.detachAllOutputs();
        attached = null;
      } else if (action === 4) {
        // Delayed cleanup of an older view must not detach its replacement.
        manager.detachOutput(oldAttachments[Math.floor(next() * oldAttachments.length)] ?? 'never-attached');
      } else if (action === 5) {
        dimensions[index] = { cols: 60 + Math.floor(next() * 40), rows: 12 + Math.floor(next() * 20) };
        const dims = dimensions[index]!;
        expect(manager.resize(sessions[index]!.id, dims.cols, dims.rows).accepted).toBe(true);
      } else await assertHistory(index);
      expect(manager.diagnostics().filter((item) => item.output.deliveryEnabled).map((item) => item.sessionId))
        .toEqual(attached ? [sessions[attached.index]!.id] : []);
    }
    for (let index = 0; index < 3; index++) await assertHistory(index);
    manager.detachAllOutputs();
    attached = null;
    expect(manager.diagnostics().every((item) => !item.flow.paused && item.output.inFlightBytes === 0)).toBe(true);
  } catch (error) {
    throw new Error(`IRIS_TERMINAL_SEED=${seed} IRIS_TERMINAL_CASES=${caseIndex + 1}; case=${caseIndex}; trace=${JSON.stringify(trace)}`, { cause: error });
  } finally { await manager.shutdown(); }
});
