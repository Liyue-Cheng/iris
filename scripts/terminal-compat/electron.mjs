#!/usr/bin/env node
// Real Chromium renderer checks; no app build, user profile or live project needed.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
// Vite declares esbuild as a dependency. Resolve through Vite's package instead
// of depending on npm hoisting that transitive package into the repository root.
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');
let output = resolve(root, '.cache/terminal-compat', `electron-${Date.now()}`);
let requireWebgl = false;
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--output' && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) output = resolve(process.argv[++i]);
  else if (process.argv[i] === '--require-webgl') requireWebgl = true;
  else throw new Error(`Unknown or incomplete argument: ${process.argv[i]}`);
}
mkdirSync(output, { recursive: true });
const tempRoot = resolve(tmpdir());
const profile = mkdtempSync(join(tempRoot, 'iris-terminal-compat-'));
const resultFile = join(output, 'electron-result.json');
const runId = randomUUID();
const env = { ...process.env, IRIS_COMPAT_PROFILE: profile, IRIS_COMPAT_OUTPUT: output,
  IRIS_COMPAT_RUN_ID: runId, IRIS_COMPAT_REQUIRE_WEBGL: requireWebgl ? '1' : '0' };
for (const name of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'IRIS_DEVTOOLS', 'PORTABLE_EXECUTABLE_DIR']) delete env[name];
try {
  await build({ entryPoints: [join(root, 'scripts/terminal-compat/electron-renderer.ts')],
    outfile: join(profile, 'renderer.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
    alias: { '@shared': join(root, 'src/shared'), '@renderer': join(root, 'src/renderer') },
    define: { 'import.meta.env.DEV': 'false' }, logLevel: 'silent' });
  await build({ entryPoints: [join(root, 'src/main/terminal/terminal-mirror.ts')],
    outfile: join(profile, 'mirror.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  writeFileSync(join(profile, 'index.html'), '<!doctype html><meta charset="utf-8"><title>Terminal compatibility fixture</title><link rel="stylesheet" href="renderer.css"><style>body{margin:0;background:#171720}#terminal{margin:12px;width:1000px;height:620px}.host{width:100%;height:100%}</style><div id="terminal"></div><script src="renderer.js"></script>');
  const child = spawn(require('electron'), [join(root, 'scripts/terminal-compat/electron-probe.cjs')], {
    cwd: root, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  const inspect = (chunk) => { log += chunk.toString(); process.stdout.write(chunk); };
  child.stdout.on('data', inspect);
  child.stderr.on('data', inspect);
  let timedOut = false;
  let interrupted = false;
  const kill = () => {
    if (!child.pid || child.exitCode !== null) return;
    if (process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', () => child.kill('SIGKILL'));
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
  };
  const interrupt = () => { interrupted = true; kill(); };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const timeout = setTimeout(() => {
    timedOut = true;
    kill();
  }, 90_000);
  let code;
  try {
    code = await new Promise((done, reject) => { child.once('error', reject); child.once('close', done); });
  } finally {
    clearTimeout(timeout);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    writeFileSync(join(output, 'electron.log'), log);
  }
  if (timedOut) throw new Error('Electron compatibility check exceeded 90 seconds');
  if (interrupted) throw new Error('Electron compatibility check interrupted');
  const report = JSON.parse(readFileSync(resultFile, 'utf8'));
  if (report.runId !== runId) throw new Error('Electron did not produce a report for this invocation');
  if (code !== 0 || !['PASS', 'BLOCKED'].includes(report.status) || (requireWebgl && report.status === 'BLOCKED')) process.exitCode = 1;
  console.log(`[terminal-electron] ${report.status}: ${resultFile}`);
} catch (error) {
  writeFileSync(resultFile, JSON.stringify({ runId, status: 'FAIL', error: String(error), renderers: [] }, null, 2));
  console.error(error);
  process.exitCode = 1;
} finally {
  const rel = relative(tempRoot, profile);
  if (!isAbsolute(rel) && !rel.startsWith('..') && rel.startsWith('iris-terminal-compat-')) {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
