#!/usr/bin/env node
// Run the production close paths in hidden Electron windows and an isolated home.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!existsSync(join(root, 'out/main/index.js'))) throw new Error('Run npm run build first.');
const tempRoot = resolve(tmpdir());
const profile = mkdtempSync(join(tempRoot, 'iris-window-close-'));
const projects = Array.from({ length: 4 }, (_, index) => join(profile, `project-${index + 1}`));
for (const project of projects) {
  const docs = join(project, '.iris/default/status');
  mkdirSync(docs, { recursive: true });
  writeFileSync(join(docs, 'close-check.md'), '---\ntitle: Close check\nstatus: Active\n---\nClose test document.\n');
}
mkdirSync(join(profile, '.iris-dev'), { recursive: true });
writeFileSync(join(profile, '.iris-dev/settings.json'), JSON.stringify({
  version: 1,
  behavior: { restoreProjectsOnStartup: true, confirmOnQuit: true, autoCheckUpdates: false },
  project: { openRoots: projects.slice(0, 3) },
}));
const env = { ...process.env, IRIS_CLOSE_PROFILE: profile, IRIS_CLOSE_ROOT: root,
  IRIS_CLOSE_FINAL: process.argv.includes('--final-close') ? 'close' : 'quit' };
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'IRIS_DEVTOOLS', 'PORTABLE_EXECUTABLE_DIR']) delete env[key];
try {
  const child = spawn(require('electron'), [join(root, 'scripts/fixtures/window-close-probe.cjs')], {
    cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const inspect = (chunk) => { output += chunk.toString(); process.stdout.write(chunk); };
  child.stdout.on('data', inspect);
  child.stderr.on('data', inspect);
  const timeout = setTimeout(() => {
    if (process.platform === 'win32') spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
    else child.kill('SIGKILL');
  }, 100_000);
  try {
    const code = await new Promise((done, reject) => { child.once('error', reject); child.once('close', done); });
    if (code !== 0 || !output.includes('[window-close] PASS')) throw new Error('Window close smoke failed.');
  } finally { clearTimeout(timeout); }
} finally {
  const rel = relative(tempRoot, profile);
  if (!isAbsolute(rel) && !rel.startsWith('..') && rel.startsWith('iris-window-close-')) {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
