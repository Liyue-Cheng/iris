#!/usr/bin/env node
// Run: node scripts/terminal-compat/replay-benchmark.mjs [baseline-ref] [samples]
// Compares only the replay controller; common production dependencies are held
// constant. Results are renderer component measurements, not click-to-paint UX.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
const baseline = git('rev-parse', '--verify', `${process.argv[2] ?? 'fa88f817'}^{commit}`);
const count = Number(process.argv[3] ?? 30);
if (!Number.isInteger(count) || count < 1 || count > 1000) throw new Error('Samples must be 1..1000');
const output = join(root, '.cache/replay-benchmark', `${new Date().toISOString().replaceAll(':', '-')}-${process.pid}`);
mkdirSync(output, { recursive: true });
const baselineSource = git('show', `${baseline}:src/renderer/terminal/replay-controller.ts`);
writeFileSync(join(output, 'baseline-controller.ts'), baselineSource);
await build({ entryPoints: [join(root, 'scripts/terminal-compat/replay-benchmark-renderer.ts')],
  outfile: join(output, 'renderer.js'), bundle: true, platform: 'browser', format: 'iife', logLevel: 'silent',
  alias: { '@shared': join(root, 'src/shared'), '@renderer': join(root, 'src/renderer') },
  plugins: [{ name: 'baseline', setup(builder) {
    builder.onResolve({ filter: /^baseline-replay-controller$/ }, () => ({ path: 'baseline', namespace: 'baseline' }));
    builder.onLoad({ filter: /.*/, namespace: 'baseline' }, () => ({ contents: baselineSource,
      loader: 'ts', resolveDir: join(root, 'src/renderer/terminal') }));
  } }],
});
await build({ entryPoints: [join(root, 'src/main/terminal/terminal-mirror.ts')],
  outfile: join(output, 'mirror.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
const { TerminalMirror } = require(join(output, 'mirror.cjs'));
const samples = {};
for (const [name, lines] of [['plain100', 100], ['plain1000', 1000], ['plain5000', 5000], ['combining5000', 5000], ['ansi5000', 5000]]) {
  const mirror = new TerminalMirror(120, 30, 5000);
  try {
    const plain = i => String(i).padStart(5, '0') + ' ' + 'x'.repeat(104);
    const colored = i => String(i).padStart(5, '0') + Array.from({ length: 16 }, (_, j) => `\x1b[38;5;${j + 1}m中e\u0301`).join('') + '\x1b[0m';
    mirror.write(Array.from({ length: lines }, (_, i) => name === 'ansi5000' ? colored(i) : plain(i)).join('\r\n') +
      (name === 'combining5000' ? '\r\n\u0301end' : '') + '\x1b[?100');
    const snapshot = await mirror.snapshot(5000, 10000);
    samples[name] = { ...snapshot, data: Buffer.from(snapshot.data).toString('base64'), cols: 120, rows: 30, lastSeq: 0 };
  } finally { mirror.dispose(); }
}
writeFileSync(join(output, 'snapshots.json'), JSON.stringify(samples, (_key, value) => value instanceof Uint32Array ? { $u32: [...value] } : value));
writeFileSync(join(output, 'index.html'), '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; style-src \'self\' \'unsafe-inline\'"><link rel="stylesheet" href="renderer.css"><script defer src="renderer.js"></script>');
writeFileSync(join(output, 'probe.cjs'), `
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), path = require('node:path');
app.setPath('userData', path.join(__dirname, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { backgroundThrottling: false } });
  win.webContents.on('console-message', event => console.log(event.message));
  await win.loadFile(path.join(__dirname, 'index.html'));
  const serialized = fs.readFileSync(path.join(__dirname, 'snapshots.json'), 'utf8');
  const result = await win.webContents.executeJavaScript('window.runReplayBenchmark(' + JSON.stringify(serialized) + ', ${count})');
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(result, null, 2));
  win.destroy(); app.quit();
}).catch(error => { console.error(error); app.exit(1); });
`);
const env = { ...process.env };
for (const name of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'IRIS_DEVTOOLS', 'PORTABLE_EXECUTABLE_DIR']) delete env[name];
console.log(`Replay benchmark: baseline=${baseline} samples=${count}\nArtifacts: ${output}`);
const child = spawn(require('electron'), [join(output, 'probe.cjs')], {
  cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { log += bytes; process.stdout.write(bytes); });
const timeout = setTimeout(() => child.kill(), Math.max(180000, count * 15000));
const stop = () => child.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
let code;
try {
  code = await new Promise((done, reject) => { child.once('error', reject); child.once('close', done); });
} finally {
  clearTimeout(timeout);
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  writeFileSync(join(output, 'electron.log'), log);
}
if (code !== 0) throw new Error(`Benchmark Electron exited ${code}`);
const result = JSON.parse(readFileSync(join(output, 'results.json'), 'utf8'));
const report = { baseline, candidate: git('rev-parse', 'HEAD'), dirty: Boolean(git('status', '--porcelain')),
  count, node: process.version, ...result,
  scope: 'Controller start to reveal callback, in a hidden Electron window; excludes main snapshot/IPC, React, navigation and actual visible paint.' };
writeFileSync(join(output, 'results.json'), JSON.stringify(report, null, 2));
console.log(`Results: ${join(output, 'results.json')}`);
