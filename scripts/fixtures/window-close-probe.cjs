const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const { mkdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const os = require('node:os');
const { syncBuiltinESMExports } = require('node:module');

const profile = process.env.IRIS_CLOSE_PROFILE;
const root = process.env.IRIS_CLOSE_ROOT;
os.homedir = () => profile;
syncBuiltinESMExports();
for (const name of ['home', 'appData', 'userData', 'sessionData']) {
  const path = join(profile, name);
  mkdirSync(path, { recursive: true });
  app.setPath(name, path);
}
app.getAppPath = () => root;
app.getVersion = () => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
BrowserWindow.prototype.show = function () {};
let choice = 1;
let confirmations = 0;
dialog.showMessageBoxSync = () => { confirmations++; return choice; };
const windows = [];
const ready = new Set();
const flushes = new Map();
const rejectFlush = new Set();
let failed = false;
let approvedQuit = false;
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => handle(channel, (event, request) => {
  if (channel === 'app:flush-done') {
    const id = BrowserWindow.fromWebContents(event.sender)?.id;
    flushes.set(id, (flushes.get(id) ?? 0) + 1);
    if (rejectFlush.has(id)) request = { ...request, payload: { ...request.payload, ok: false } };
  }
  return listener(event, request);
});
function fail(error) {
  if (failed) return;
  failed = true;
  console.error('[window-close] FAIL', error.stack ?? error);
  choice = 0;
  app.quit();
  setTimeout(() => app.exit(1), 8000);
}
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
app.on('browser-window-created', (_event, win) => {
  windows.push(win);
  win.webContents.once('did-finish-load', () => ready.add(win.id));
  win.webContents.on('preload-error', (_event, _path, error) => fail(error));
  win.webContents.on('render-process-gone', (_event, details) => fail(new Error(JSON.stringify(details))));
});
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(predicate, message) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(50);
  }
  throw new Error(message);
}
const invoke = (win, channel, payload) => win.webContents.executeJavaScript(
  `window.api.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload) ?? 'undefined'})`,
);
async function scopeFor(win) {
  let scope;
  await until(async () => {
    if (!ready.has(win.id)) return false;
    scope = (await invoke(win, 'window:bootstrap')).activeScope;
    return Boolean(scope);
  }, 'Project did not become ready');
  return scope;
}
function assertAlive(pid) { assert.doesNotThrow(() => process.kill(pid, 0), `PTY ${pid} must survive`); }
async function verifySurvivor(win, scope, session) {
  assert.equal(win.isDestroyed(), false);
  assertAlive(session.pid);
  const snapshot = await invoke(win, 'session:list', { expectedScope: scope });
  assert.equal(snapshot.sessions.find((entry) => entry.id === session.id)?.pid, session.pid);
  const sent = await invoke(win, 'session:input', {
    expectedScope: scope, sessionId: session.id, data: Buffer.from('\r').toString('base64'),
  });
  assert.equal(sent.accepted, true);
}

async function run() {
  await until(() => windows.length === 3 && ready.size === 3, 'Three windows did not load');
  const [first, second, survivor] = windows;
  const scopes = await Promise.all(windows.map(scopeFor));
  const sessions = await Promise.all(windows.map((win, i) => invoke(win, 'session:open', {
    expectedScope: scopes[i], docPath: null, workspacePath: '.iris/default', agentId: 'shell', cols: 80, rows: 24,
  })));
  rejectFlush.add(first.id);
  first.close();
  await until(() => flushes.get(first.id) === 1, 'Rejected close did not flush');
  await sleep(150);
  assert.equal(first.isDestroyed(), false);
  assert.equal(confirmations, 0);
  await verifySurvivor(first, scopes[0], sessions[0]);
  await verifySurvivor(survivor, scopes[2], sessions[2]);
  rejectFlush.delete(first.id);

  first.close();
  await until(() => confirmations === 1, 'Cancel confirmation missing');
  assert.equal(first.isDestroyed(), false);
  await verifySurvivor(first, scopes[0], sessions[0]);

  // A canceled application quit must preserve every window's backend.
  const beforeGlobalCancel = confirmations;
  app.quit();
  await until(() => confirmations > beforeGlobalCancel, 'Multi-window quit confirmation missing');
  await sleep(150);
  for (let index = 0; index < 3; index++) {
    await verifySurvivor(windows[index], scopes[index], sessions[index]);
    assert.equal(await windows[index].webContents.executeJavaScript(`document.getElementById('root').hasAttribute('inert')`), false);
  }
  console.log('[window-close] canceled application quit preserved all three windows and PTYs');

  // Edit through the real editor DOM; the close handshake must preserve it.
  await first.webContents.executeJavaScript(`document.querySelector('button[aria-label=".iris/default/status/close-check.md"]').click()`);
  await until(() => first.webContents.executeJavaScript(`Boolean(document.querySelector('.crepe-host .ProseMirror'))`), 'Editor did not load');
  // Crepe establishes its hydration baseline over three animation frames.
  await first.webContents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))`);
  await sleep(300);
  const marker = 'WindowCloseSaved';
  await first.webContents.executeJavaScript(`(() => {
    const editor = document.querySelector('.crepe-host .ProseMirror');
    editor.focus();
    const selection = getSelection(); const range = document.createRange();
    range.selectNodeContents(editor); range.collapse(false); selection.removeAllRanges(); selection.addRange(range);
    if (!document.execCommand('insertText', false, ${JSON.stringify(marker)})) throw new Error('Editor insertion failed');
  })()`);
  await until(() => first.webContents.executeJavaScript(`document.querySelector('.crepe-host .ProseMirror').textContent.includes(${JSON.stringify(marker)})`), 'Editor insertion did not reach the DOM');
  await sleep(300);
  choice = 0;
  first.close();
  await until(() => first.isDestroyed(), 'Approved first-window close did not finish');
  assert.match(readFileSync(join(profile, 'project-1/.iris/default/status/close-check.md'), 'utf8'), /WindowCloseSaved/);
  await verifySurvivor(second, scopes[1], sessions[1]);
  await verifySurvivor(survivor, scopes[2], sessions[2]);
  console.log('[window-close] first close, rejected flush, canceled confirmation, saved editor and surviving PTYs verified');

  await invoke(survivor, 'window:open-project', { root: join(profile, 'project-4') });
  await until(() => windows.length === 4, 'Fourth window missing');
  const fourth = windows[3];
  await scopeFor(fourth);
  // Real renderer close IPC and native close at the same time.
  await invoke(second, 'window:close');
  fourth.close();
  await until(() => second.isDestroyed() && fourth.isDestroyed(), 'Concurrent closes did not settle');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  await verifySurvivor(survivor, scopes[2], sessions[2]);
  console.log('[window-close] concurrent second/fourth closes preserved third window and PTY');

  choice = 1;
  const before = confirmations;
  app.quit();
  await until(() => confirmations > before, 'Global quit confirmation missing');
  await sleep(150);
  await verifySurvivor(survivor, scopes[2], sessions[2]);
  assert.equal(await survivor.webContents.executeJavaScript(`document.getElementById('root').hasAttribute('inert')`), false);
  console.log('[window-close] canceled global quit preserved window and PTY');
  choice = 0;
  approvedQuit = true;
  if (process.env.IRIS_CLOSE_FINAL === 'close') {
    survivor.close();
    if (process.platform === 'darwin') {
      await until(() => survivor.isDestroyed(), 'Last macOS window did not close');
      assert.equal(BrowserWindow.getAllWindows().length, 0);
      console.log('[window-close] macOS keeps the application after its last window closes');
      app.quit();
    }
  } else app.quit();
}
app.on('will-quit', () => {
  if (failed) return app.exit(1);
  if (!approvedQuit) return fail(new Error('Unexpected application quit'));
  console.log('[window-close] PASS — close isolation, save/cancel, concurrent close, PTY survival; final=' + process.env.IRIS_CLOSE_FINAL);
});
setTimeout(() => fail(new Error('Window-close smoke exceeded its deadline')), 85_000);
import(pathToFileURL(join(root, 'out/main/index.js')).href).then(() => run()).catch(fail);
