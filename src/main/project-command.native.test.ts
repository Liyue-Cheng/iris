import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { TerminalSessionManager } from './terminal-session-manager';
import { isProcessAlive } from './platform/process-tree';
import type { SettingsManager } from './settings-manager';

// Opt in on a host with working native node-pty bindings and npm on PATH.
it.runIf(process.env.IRIS_TEST_COMMAND_PTY === '1')('restarts an npm child on one port five times', async () => {
  const root = await mkdtemp(join(tmpdir(), 'iris-toolbar-'));
  const manager = new TerminalSessionManager({
    get: () => ({ appearance: { theme: 'paper' }, advanced: { activeIdleThresholdSeconds: 2 } }),
  } as unknown as SettingsManager);
  const input = {
    actionId: 'dev', actionIndex: 0, description: 'Dev', command: 'npm run dev',
    projectGeneration: 1, projectRoot: root, cols: 100, rows: 30,
  };
  let sid: string | null = null;
  let previous = 0;
  let port = 0;
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.cjs' } }));
    await writeFile(join(root, 'server.cjs'), `
      const fs = require('node:fs')
      const port = fs.existsSync('port') ? Number(fs.readFileSync('port')) : 0
      const server = require('node:http').createServer((_, res) => res.end(String(process.pid)))
      server.listen(port, '127.0.0.1', () => fs.writeFileSync('port', String(server.address().port)))
      setTimeout(() => process.exit(1), 45000).unref()
    `);
    for (let i = 0; i <= 5; ++i) {
      const session = await manager.restartCommandSession(input, sid, async () => {});
      expect(manager.list().map(s => s.id)).toEqual([session.id]);
      expect(session.id).not.toBe(sid);
      sid = session.id;
      if (previous) expect(isProcessAlive(previous)).toBe(false);
      await vi.waitFor(async () => {
        if (!port) port = Number(await readFile(join(root, 'port'), 'utf8'));
        const response = await fetch('http://127.0.0.1:' + port, { headers: { connection: 'close' } });
        const pid = Number(await response.text());
        expect(pid).toBeGreaterThan(1);
        expect(pid).not.toBe(previous);
        previous = pid;
      }, { interval: 100, timeout: 8000 });
    }
  } finally {
    await manager.shutdown();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
  expect(isProcessAlive(previous)).toBe(false);
}, 75_000);
