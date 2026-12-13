#!/usr/bin/env node
// Real-UI regression check for issue 2026-12-02 新建文档扫描不到的潜在问题:
// documents written to disk must appear in the left pane of the production
// build without any further file event — including one written in the gap
// between the open scan and the watcher taking over.
//
// Usage: npm run build && npm run smoke:scan
//    or: node scripts/smoke-scan-gap.mjs <appRoot>
//        where <appRoot> holds package.json and an out/ built elsewhere —
//        use this while a dev instance is running from the repository's out/.
//
// Runs the built app (out/) hidden, with an isolated profile and a temporary
// project; never touches the user's settings or projects. Manual pre-release
// check, not part of `npm test`.
import { spawn } from 'node:child_process';
import {
  closeSync, realpathSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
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
    if (entry.isDirectory()) newerThan(abs, since, out);
    else if (statSync(abs).mtimeMs > since) out.push(abs.slice(projectRoot.length + 1));
  }
  return out;
}
const builtAt = statSync(join(appRoot, 'out/main/app-main.js')).mtimeMs;
const newer = ['src/main', 'src/preload', 'src/shared', 'src/renderer']
  .flatMap((dir) => newerThan(join(projectRoot, dir), builtAt, []));
if (newer.length > 0) {
  console.warn(`[smoke:scan] WARNING: ${newer.length} source file(s) changed after this build; results may not reflect them:`);
  for (const file of newer.slice(0, 10)) console.warn(`  ${file}`);
}

const profile = mkdtempSync(join(realpathSync(tmpdir()), 'iris-smoke-scan-'));
// The launcher must resolve `chokidar` exactly as the main bundle does, so it
// lives under the repository (git-ignored node_modules cache), not in temp.
const launcherDir = join(projectRoot, 'node_modules/.cache/iris-smoke-scan');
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
const rel = (name) => '.iris/default/issue/' + name + '.md';
const body = (name) => '---\ntitle: ' + name + '\nstatus: Todo\n---\n';
function write(path, text) {
  const abs = join(project, path);
  fs.mkdirSync(join(abs, '..'), { recursive: true });
  fs.writeFileSync(abs, text);
}
write(rel('baseline'), body('baseline'));
write('.iris/peer/issue/peer-baseline.md', body('peer-baseline'));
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
let injected = false;
function finish(code, detail) {
  if (finished) return;
  finished = true;
  fs.writeFileSync(resultPath, JSON.stringify({ code, detail, stages }, null, 2));
  app.exit(code);
}
process.on('uncaughtException', (e) => finish(1, e.stack));
process.on('unhandledRejection', (e) => finish(1, String(e && e.stack || e)));
setTimeout(() => finish(1, 'overall deadline exceeded'), 90000);

async function visible(contents, paths) {
  return contents.executeJavaScript('(' + ((list) => list.map((path) => ({
    path, visible: Boolean(document.querySelector('button[aria-label="' + CSS.escape(path) + '"]')),
  }))).toString() + ')(' + JSON.stringify(paths) + ')');
}
async function until(what, fn, ms) {
  const end = Date.now() + ms;
  do { if (await fn()) return Date.now(); await pause(100); } while (Date.now() < end);
  throw new Error(what + ' not visible within ' + ms + ' ms');
}
async function expandWorkspaces(contents) {
  await contents.executeJavaScript(
    "Array.from(document.querySelectorAll('button[aria-label]')).forEach((el) => { if (/^(展开|Expand)/.test(el.getAttribute('aria-label') || '')) el.click(); })",
  );
}
async function allVisible(contents, paths) {
  await expandWorkspaces(contents);
  return (await visible(contents, paths)).every((item) => item.visible);
}

app.on('browser-window-created', (_e, win) => {
  const contents = win.webContents;
  contents.on('preload-error', (_e, _p, error) => finish(1, error.stack));
  contents.on('render-process-gone', (_e, details) => finish(1, JSON.stringify(details)));
  contents.once('did-finish-load', () => { void (async () => {
    await until('baseline', async () => (await visible(contents, [rel('baseline')]))[0].visible, 20000);

    // 1. Startup gap: written right before the watcher was created. Must
    //    appear on its own (watcher-ready resync), with no further writes.
    if (!injected) throw new Error('startup-gap injection did not run');
    const gapStart = Date.now();
    await until('startup-gap document', async () => (await visible(contents, [rel('startup-gap')]))[0].visible, 5000);
    stages.push({ stage: 'startup-gap', ok: true, ms: Date.now() - gapStart });

    // 2. Ordinary writes in every shape an editor or agent produces.
    const expected = [];
    for (let i = 0; i < 12; i++) {
      const path = i % 4 === 3 ? '.iris/peer/issue/nested/ui-' + i + '.md' : rel('ui-' + i);
      expected.push(path);
      if (i % 4 === 0) { write(path, ''); await pause(20); write(path, body('ui-' + i)); }
      else if (i % 4 === 1) { write(path, '---\ntitle: ui-' + i + '\n'); await pause(20); fs.appendFileSync(join(project, path), 'status: Todo\n---\n'); }
      else if (i % 4 === 2) { write(path + '.tmp', body('ui-' + i)); fs.renameSync(join(project, path + '.tmp'), join(project, path)); }
      else write(path, body('ui-' + i));
    }
    const writesDone = Date.now();
    try {
      await until('ordinary writes', () => allVisible(contents, expected), 10000);
    } catch (error) {
      const missing = (await visible(contents, expected)).filter((item) => !item.visible).map((item) => item.path);
      const toggles = await contents.executeJavaScript("Array.from(document.querySelectorAll('[aria-expanded]')).map((el) => (el.getAttribute('aria-label') || el.textContent.trim().slice(0, 30)) + '=' + el.getAttribute('aria-expanded'))");
      throw new Error(error.message + ' missing=' + JSON.stringify(missing) + ' toggles=' + JSON.stringify(toggles));
    }
    stages.push({ stage: 'ordinary-writes', ok: true, docs: expected.length, ms: Date.now() - writesDone });

    // 3. Continuous writer: refreshes must arrive while it is still writing.
    const burst = [];
    let seenDuringWrites = 0;
    for (let i = 0; i < 40; i++) {
      const path = rel('burst-' + i);
      burst.push(path);
      write(path, body('burst-' + i));
      await pause(60);
      if (i === 39) seenDuringWrites = (await visible(contents, burst)).filter((item) => item.visible).length;
    }
    if (seenDuringWrites === 0) throw new Error('no burst document became visible while writes continued');
    await until('burst writes', () => allVisible(contents, burst), 10000);
    stages.push({ stage: 'continuous-writer', ok: true, docs: burst.length, visibleBeforeWriterStopped: seenDuringWrites });

    // Report (not fail on) any warning the window shows: a scan warning here
    // would mean a degraded projection even though documents appeared.
    const warnings = await contents.executeJavaScript(
      "Array.from(document.querySelectorAll('button[aria-label]')).map((b) => b.getAttribute('aria-label')).filter((l) => /警告|warning/i.test(l))",
    );
    let details = '';
    if (warnings.length > 0) {
      await contents.executeJavaScript(
        "Array.from(document.querySelectorAll('button[aria-label]')).find((b) => /警告|warning/i.test(b.getAttribute('aria-label')))?.click()",
      );
      await pause(500);
      details = await contents.executeJavaScript(
        "(document.querySelector('[role=\"dialog\"], [data-radix-popper-content-wrapper]')?.innerText || '').slice(0, 600)",
      );
    }
    stages.push({ stage: 'window-warnings', warnings, details });
    finish(0, 'all documents appeared without manual refresh');
  })().catch((e) => finish(1, e.stack)); });
});

(async () => {
  const { default: chokidar } = await import('chokidar');
  const original = chokidar.watch;
  chokidar.watch = function (paths, options) {
    if (!injected && (paths === project || (Array.isArray(paths) && paths.includes(join(project, '.iris'))))) {
      injected = true;
      write(rel('startup-gap'), body('startup-gap'));
    }
    return original.call(this, paths, options);
  };
  await import(pathToFileURL(join(appRoot, 'out/main/index.js')).href);
})().catch((e) => finish(1, e.stack));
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
  const child = spawn(require('electron'), [launcher, '--disable-gpu', ...(process.platform === 'darwin' ? [] : ['--no-sandbox'])], {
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
  for (const stage of result?.stages ?? []) console.log('[smoke:scan] ok', JSON.stringify(stage));
  if (code === 0 && result?.code === 0) {
    console.log('[smoke:scan] PASS —', result.detail, `(app: ${appRoot})`);
    exitCode = 0;
  } else {
    console.log('[smoke:scan] FAIL —', result?.detail ?? `electron exited with ${code}`);
    console.log('[smoke:scan] electron log:\n' + readFileSync(logPath, 'utf8').slice(-4000));
  }
} finally {
  if (exitCode === 0) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  else console.log('[smoke:scan] profile kept for inspection:', profile);
}
process.exit(exitCode);
