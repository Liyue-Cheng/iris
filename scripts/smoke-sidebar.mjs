#!/usr/bin/env node
// Real-UI regression check for issue 2026-12-02 新建文档扫描不到的潜在问题,
// follow-up audit (left pane interaction chain): document moves made through
// the lens's real drop handlers, in the production build, against the real
// main process and file system:
//   1. two same-named documents dropped into one section at once — one move
//      wins, the other is refused, no file is lost (finding 1);
//   2. a drop into a collapsed section reveals the moved document (finding 8);
//   3. back-to-back moves of one document end where the last one put it, and
//      the lens never shows a path twice (findings 6 and 7).
// Drops are DOM drag events dispatched on the lens rows (dragstart → dragover
// → drop), so they run the same React handlers as a mouse drag; the OS-level
// drag session itself (cancel, focus loss) is not exercised.
//
// Usage: npm run build && npm run smoke:sidebar
//    or: node scripts/smoke-sidebar.mjs <appRoot>
//        where <appRoot> holds package.json and an out/ built elsewhere —
//        use this while a dev instance is running from the repository's out/.
//
// Runs the built app (out/) hidden, with an isolated profile and a temporary
// project; never touches the user's settings or projects. Manual pre-release
// check, not part of `npm test`.
import { spawn } from 'node:child_process';
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = resolve(process.argv[2] ?? projectRoot);
const mainEntry = join(appRoot, 'out/main/index.js');
if (!existsSync(mainEntry)) throw new Error(`Production build missing in ${appRoot} — run npm run build first.`);

// Warn when testing a build older than its sources: that is the very
// stale-code situation this check must not be fooled by.
function newerThan(dir, since, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') newerThan(abs, since, out); }
    else if (statSync(abs).mtimeMs > since) out.push(abs.slice(projectRoot.length + 1));
  }
  return out;
}
const builtAt = statSync(join(appRoot, 'out/main/app-main.js')).mtimeMs;
const newer = ['src/main', 'src/preload', 'src/shared', 'src/renderer']
  .flatMap((dir) => newerThan(join(projectRoot, dir), builtAt, []));
if (newer.length > 0) {
  console.warn(`[smoke:sidebar] WARNING: ${newer.length} source file(s) changed after this build; results may not reflect them:`);
  for (const file of newer.slice(0, 10)) console.warn(`  ${file}`);
}

const profile = mkdtempSync(join(resolve(tmpdir()), 'iris-smoke-sidebar-'));
// The launcher must resolve `chokidar` exactly as the main bundle does, so it
// lives under the repository (git-ignored node_modules cache), not in temp.
const launcherDir = join(projectRoot, 'node_modules/.cache/iris-smoke-sidebar');
mkdirSync(launcherDir, { recursive: true });
const launcher = join(launcherDir, 'launch.cjs');
const resultPath = join(profile, 'result.json');
const logPath = join(profile, 'electron.log');

writeFileSync(launcher, String.raw`
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { syncBuiltinESMExports } = require('node:module');
const profile = process.env.IRIS_SMOKE_PROFILE;
const appRoot = process.env.IRIS_SMOKE_APP_ROOT;
const resultPath = process.env.IRIS_SMOKE_RESULT;
const project = join(profile, 'project');
const ISSUE = '.iris/default/issue/';
const body = (name) => '---\ntitle: ' + name + '\nstatus: Todo\n---\n' + name + '\n';
function write(path, text) {
  const abs = join(project, path);
  fs.mkdirSync(join(abs, '..'), { recursive: true });
  fs.writeFileSync(abs, text);
}
const read = (path) => { try { return fs.readFileSync(join(project, path), 'utf8'); } catch { return null; } };
write(ISSUE + 'a/same.md', body('from-a'));
write(ISSUE + 'b/same.md', body('from-b'));
fs.mkdirSync(join(project, ISSUE + 'dest'), { recursive: true });
write(ISSUE + 'loose.md', body('loose'));
fs.mkdirSync(join(project, ISSUE + 'shut'), { recursive: true });
write(ISSUE + 'hop.md', body('hop'));
fs.mkdirSync(join(project, ISSUE + 's1'), { recursive: true });
fs.mkdirSync(join(project, ISSUE + 's2'), { recursive: true });
for (const namespace of ['.iris', '.iris-dev']) {
  const folder = join(profile, namespace);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(join(folder, 'settings.json'), JSON.stringify({
    version: 1, behavior: { restoreProjectsOnStartup: true }, project: { openRoots: [project] },
  }));
}
os.homedir = () => profile;
syncBuiltinESMExports();
for (const name of ['home', 'appData', 'userData', 'sessionData']) {
  const path = join(profile, name);
  fs.mkdirSync(path, { recursive: true });
  app.setPath(name, path);
}
app.getAppPath = () => appRoot;
app.getVersion = () => JSON.parse(fs.readFileSync(join(appRoot, 'package.json'), 'utf8')).version;
BrowserWindow.prototype.show = function () {};

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const stages = [];
let finished = false;
function finish(code, detail) {
  if (finished) return;
  finished = true;
  fs.writeFileSync(resultPath, JSON.stringify({ code, detail, stages }, null, 2));
  app.exit(code);
}
process.on('uncaughtException', (e) => finish(1, e.stack));
process.on('unhandledRejection', (e) => finish(1, String(e && e.stack || e)));
setTimeout(() => finish(1, 'overall deadline exceeded'), 90000);

const page = (contents, fn, ...args) =>
  contents.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
const rowVisible = (contents, path) => page(contents, (p) =>
  document.querySelectorAll('button[aria-label="' + CSS.escape(p) + '"]').length, path);
async function until(what, fn, ms) {
  const end = Date.now() + ms;
  do { if (await fn()) return; await pause(100); } while (Date.now() < end);
  throw new Error(what + ' within ' + ms + ' ms');
}
/** dragstart on the document row, dragover + drop on the section header. */
function dropDocs(contents, moves) {
  return page(contents, (list) => list.map(([source, section]) => {
    const row = document.querySelector('button[aria-label="' + CSS.escape(source) + '"]');
    const target = document.querySelector('[data-section-path="' + CSS.escape(section) + '"]');
    if (!row || !target) return 'missing ' + (row ? section : source);
    const dt = new DataTransfer();
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    fire(row, 'dragstart');
    fire(target, 'dragover');
    fire(target, 'drop');
    return 'dropped';
  }), moves);
}
/** Document paths shown more than once (must stay empty). */
const duplicateRows = (contents) => page(contents, () => {
  const seen = new Map();
  for (const el of document.querySelectorAll('button[aria-label^=".iris/"]')) {
    const label = el.getAttribute('aria-label');
    seen.set(label, (seen.get(label) || 0) + 1);
  }
  return [...seen].filter(([, n]) => n > 1).map(([label]) => label);
});

app.on('browser-window-created', (_e, win) => {
  const contents = win.webContents;
  contents.on('preload-error', (_e, _p, error) => finish(1, error.stack));
  contents.on('render-process-gone', (_e, details) => finish(1, JSON.stringify(details)));
  contents.once('did-finish-load', () => { void (async () => {
    await until('lens rows visible', async () => (await rowVisible(contents, ISSUE + 'a/same.md')) === 1, 20000);

    // 1. Two same-named documents dropped into one section in one task.
    const dropped = await dropDocs(contents, [[ISSUE + 'a/same.md', 'dest'], [ISSUE + 'b/same.md', 'dest']]);
    if (dropped.some((d) => d !== 'dropped')) throw new Error('stage 1 could not drop: ' + JSON.stringify(dropped));
    await until('one same.md in dest', async () => (await rowVisible(contents, ISSUE + 'dest/same.md')) === 1, 8000);
    await pause(1500);
    const disk = {
      dest: read(ISSUE + 'dest/same.md'), a: read(ISSUE + 'a/same.md'), b: read(ISSUE + 'b/same.md'),
    };
    const survivors = Object.values(disk).filter((text) => text !== null).map((text) => text.includes('from-a') ? 'a' : 'b').sort();
    if (JSON.stringify(survivors) !== '["a","b"]') throw new Error('stage 1 lost a document: ' + JSON.stringify(disk));
    const leftBehind = disk.a !== null ? ISSUE + 'a/same.md' : ISSUE + 'b/same.md';
    if ((await rowVisible(contents, leftBehind)) !== 1) throw new Error('stage 1: refused document not shown at ' + leftBehind);
    const conflictShown = await page(contents, () => /同名|already exists|无法移动|Could not move/.test(document.body.innerText));
    stages.push({ stage: 'concurrent-same-name-drops', ok: true, winner: disk.dest.includes('from-a') ? 'a' : 'b', conflictShown });

    // 2. Drop into a collapsed section: the moved document must be revealed.
    const collapsed = await page(contents, () => {
      const header = document.querySelector('[data-section-path="shut"]');
      const toggle = header && [...header.querySelectorAll('button[aria-label]')].find((b) => /^(折叠|收起|Collapse)/.test(b.getAttribute('aria-label')));
      if (!toggle) return false;
      toggle.click();
      return true;
    });
    const [droppedShut] = await dropDocs(contents, [[ISSUE + 'loose.md', 'shut']]);
    if (droppedShut !== 'dropped') throw new Error('stage 2 could not drop: ' + droppedShut);
    // The row appears first as an optimistic overlay; wait for the disk too.
    await until('moved document revealed in the collapsed section', async () =>
      (await rowVisible(contents, ISSUE + 'shut/loose.md')) === 1 && read(ISSUE + 'shut/loose.md') !== null, 8000);
    await pause(1500);
    if ((await rowVisible(contents, ISSUE + 'shut/loose.md')) !== 1) throw new Error('stage 2: moved row not shown after settling');
    stages.push({ stage: 'drop-into-collapsed-section', ok: true, sectionWasCollapsed: collapsed });

    // 3. Back-to-back moves of one document.
    await dropDocs(contents, [[ISSUE + 'hop.md', 's1']]);
    await until('hop in s1', async () => (await rowVisible(contents, ISSUE + 's1/hop.md')) === 1, 8000);
    await dropDocs(contents, [[ISSUE + 's1/hop.md', 's2']]);
    await until('hop in s2', async () => (await rowVisible(contents, ISSUE + 's2/hop.md')) === 1 && read(ISSUE + 's2/hop.md') !== null, 8000);
    await pause(1500);
    const strays = [ISSUE + 'hop.md', ISSUE + 's1/hop.md'].filter((path) => read(path) !== null);
    const ghostRows = [];
    for (const path of [ISSUE + 'hop.md', ISSUE + 's1/hop.md']) if (await rowVisible(contents, path)) ghostRows.push(path);
    if (strays.length > 0 || ghostRows.length > 0) throw new Error('stage 3 leftovers: ' + JSON.stringify({ strays, ghostRows }));
    stages.push({ stage: 'back-to-back-moves', ok: true });

    const duplicates = await duplicateRows(contents);
    if (duplicates.length > 0) throw new Error('duplicate rows: ' + JSON.stringify(duplicates));
    stages.push({ stage: 'unique-rows', ok: true });
    finish(0, 'moves kept every file, revealed their targets and never duplicated a row');
  })().catch((e) => finish(1, e.stack)); });
});

import(pathToFileURL(join(appRoot, 'out/main/index.js')).href).catch((e) => finish(1, e.stack));
`);

const env = {
  ...process.env,
  IRIS_SMOKE_PROFILE: profile,
  IRIS_SMOKE_APP_ROOT: appRoot,
  IRIS_SMOKE_RESULT: resultPath,
};
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'IRIS_DEVTOOLS', 'PORTABLE_EXECUTABLE_DIR']) delete env[key];

let exitCode = 1;
try {
  // Output goes to a file: a GUI child writing into the pipe of a
  // short-lived shell on Windows can die of EPIPE.
  const log = openSync(logPath, 'w');
  const child = spawn(require('electron'), [launcher, '--disable-gpu', '--no-sandbox'], {
    cwd: projectRoot, env, windowsHide: true, stdio: ['ignore', log, log],
  });
  const timeout = setTimeout(() => {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore', windowsHide: true });
    } else child.kill('SIGKILL');
  }, 120000);
  const code = await new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('close', resolveExit);
  });
  clearTimeout(timeout);
  closeSync(log);
  const result = existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, 'utf8')) : null;
  for (const stage of result?.stages ?? []) console.log('[smoke:sidebar] ok', JSON.stringify(stage));
  if (code === 0 && result?.code === 0) {
    console.log('[smoke:sidebar] PASS —', result.detail, `(app: ${appRoot})`);
    exitCode = 0;
  } else {
    console.log('[smoke:sidebar] FAIL —', result?.detail ?? `electron exited with ${code}`);
    console.log('[smoke:sidebar] electron log:\n' + readFileSync(logPath, 'utf8').slice(-4000));
  }
} finally {
  if (exitCode === 0) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  else console.log('[smoke:sidebar] profile kept for inspection:', profile);
}
process.exit(exitCode);
