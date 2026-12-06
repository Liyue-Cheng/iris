import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { SettingsManager } from '../settings-manager';
import { TerminalSessionManager } from '../terminal-session-manager';
import { createTempDataDir, removeTempDataDir } from '../persistence';
import { quoteShellPath, terminalShellKindFromExecutable } from '@shared/terminal/shell-quoting';
import { createPlatformServices } from '../platform';
import { TerminalMirror } from './terminal-mirror';

const LINE_COUNT = 3000;
const line = (index: number): string => `IRIS_ROW_${String(index).padStart(4, '0')}:中文é😀:${String(index % 10).repeat(160)}:END`;
// Bounded, test-owned child. The handshake prevents startup and shell echo from
// being mistaken for output; a normal shell exit is tested after it completes.
const probe = `
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
const deadline = setTimeout(() => process.exit(91), 20000);
process.stdin.once('data', async () => {
  process.stdout.write('\\x1b[2J\\x1b[H');
  for (let index = 0; index < ${LINE_COUNT}; index++) {
    const text = 'IRIS_ROW_' + String(index).padStart(4, '0') + ':中文é😀:' + String(index % 10).repeat(160) + ':END\\r\\n';
    if (!process.stdout.write(text)) await new Promise(done => process.stdout.once('drain', done));
  }
  process.stdout.write('IRIS_STREAM_FINAL=${LINE_COUNT}\\r\\n', () => {
    clearTimeout(deadline);
    process.stdin.setRawMode(false);
    process.exit(0);
  });
});
process.stdout.write('IRIS_STREAM_READY\\r\\n');
`;

it.runIf(process.platform === 'win32')('drains real ConPTY renderer backpressure after detach with every Unicode line intact in replay', async () => {
  const directory = await createTempDataDir('iris-terminal-compat-');
  const script = join(directory, 'stream probe 中文.cjs');
  const services = createPlatformServices();
  const shellKind = terminalShellKindFromExecutable(services.capabilities.shell.executable);
  const command = `${shellKind === 'powershell' ? '& ' : ''}${quoteShellPath(process.execPath, shellKind)} ${quoteShellPath(script, shellKind)}`;
  const manager = new TerminalSessionManager({ get: () => ({
    agents: [{ id: 'probe', label: 'Probe', command }],
    advanced: { activeIdleThresholdSeconds: 2 }, appearance: { theme: 'rose-pine' },
  }) } as unknown as SettingsManager);
  let restored: TerminalMirror | undefined;
  try {
    await writeFile(script, probe, 'utf8');
    const session = manager.createSession({
      docPath: null, agentId: 'probe', projectRoot: directory, projectGeneration: 1, cols: 240, rows: 30,
    });
    expect(manager.attachOutput(session.id, 'before-reload')).toBe(true);
    await vi.waitFor(async () => {
      const replay = await manager.prepareReplay(session.id, 240, 30);
      expect(Buffer.from(replay.data, 'base64').toString()).toContain('IRIS_STREAM_READY');
    }, { timeout: 12_000, interval: 100 });
    expect(manager.sendInput(session.id, Buffer.from('g').toString('base64')).accepted).toBe(true);
    await vi.waitFor(() => {
      const diagnostics = manager.diagnostics()[0]!;
      expect(diagnostics.flow.blockers).toContain('renderer');
      expect(diagnostics.output.inFlightBytes).toBeGreaterThanOrEqual(384 * 1024);
    }, { timeout: 12_000, interval: 25 });
    const paused = manager.diagnostics()[0]!;
    manager.acknowledgeOutput(session.id, 'stale-renderer', paused.output.lastSeq);
    expect(manager.diagnostics()[0]!.output.inFlightBytes).toBe(paused.output.inFlightBytes);
    manager.detachOutput('before-reload');
    expect(manager.diagnostics()[0]!.flow.blockers).not.toContain('renderer');
    expect(manager.diagnostics()[0]!.output.inFlightBytes).toBe(0);

    let finalReplay = '';
    await vi.waitFor(async () => {
      const replay = await manager.prepareReplay(session.id, 240, 30);
      finalReplay = Buffer.from(replay.data, 'base64').toString();
      expect(finalReplay).toContain(`IRIS_STREAM_FINAL=${LINE_COUNT}`);
    }, { timeout: 12_000, interval: 100 });
    restored = new TerminalMirror(240, 30, 5000);
    restored.write(finalReplay);
    await restored.fence(2000, () => { throw new Error('replay parser did not drain'); });
    const rows = restored.plainText(5000).split('\n').filter((row) => row.startsWith('IRIS_ROW_'));
    expect(rows).toEqual(Array.from({ length: LINE_COUNT }, (_, index) => line(index)));
    expect(manager.get(session.id)?.pid).toBe(session.pid);
    expect(manager.attachOutput(session.id, 'after-reload')).toBe(true);
    manager.on('sessionOutput', (output) => manager.acknowledgeOutput(session.id, 'after-reload', output.seq));
    expect(manager.sendInput(session.id, Buffer.from('exit 17\r').toString('base64')).accepted).toBe(true);
    await vi.waitFor(() => expect(manager.get(session.id)).toMatchObject({ state: 'exited', exitCode: 17 }), { timeout: 8000 });
    const retained = await manager.prepareReplay(session.id, 240, 30);
    expect(Buffer.from(retained.data, 'base64').toString()).toContain(`IRIS_STREAM_FINAL=${LINE_COUNT}`);
  } catch (error) {
    // Flight-recorder and byte counters accompany failed CI runs without copying
    // arbitrary user terminal output (all sessions here are fixture-owned).
    throw new Error(`Native compatibility diagnostics: ${JSON.stringify(manager.diagnostics())}`, { cause: error });
  } finally {
    restored?.dispose();
    await manager.shutdown();
    await removeTempDataDir(directory);
  }
}, 50_000);
