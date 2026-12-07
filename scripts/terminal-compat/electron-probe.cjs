const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const os = require('node:os');

const profile = process.env.IRIS_COMPAT_PROFILE;
const output = process.env.IRIS_COMPAT_OUTPUT;
const { TerminalMirror } = require(join(profile, 'mirror.cjs'));
for (const name of ['userData', 'sessionData']) {
  const path = join(profile, name); mkdirSync(path, { recursive: true }); app.setPath(name, path);
}
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const report = { runId: process.env.IRIS_COMPAT_RUN_ID, status: 'PASS', startedAt: new Date().toISOString(),
  environment: { platform: process.platform, release: os.release(), arch: process.arch, versions: process.versions }, renderers: [] };
let win;
let finished = false;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
function finish(error) {
  if (finished) return;
  finished = true;
  if (error) { report.status = 'FAIL'; report.error = error.stack ?? String(error); console.error(report.error); }
  if (app.isReady()) report.environment.gpuFeatures = app.getGPUFeatureStatus();
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(output, 'electron-result.json'), JSON.stringify(report, null, 2));
  const code = report.status === 'FAIL' || (report.status === 'BLOCKED' && process.env.IRIS_COMPAT_REQUIRE_WEBGL === '1') ? 1 : 0;
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(code);
}
process.on('uncaughtException', finish);
process.on('unhandledRejection', finish);
const call = (method, ...args) => win.webContents.executeJavaScript(`window.terminalCompat[${JSON.stringify(method)}](...${JSON.stringify(args)})`);
const encode = (value) => JSON.stringify(value, (_key, item) => item instanceof Uint32Array ? { $u32: Array.from(item) } : item);
async function screenshot(name) {
  const image = await win.webContents.capturePage();
  assert(!image.isEmpty(), 'Chromium screenshot was empty');
  writeFileSync(join(output, `${name}.png`), image.toPNG());
  return image;
}
// A whole-window bitmap can change size while hidden Windows chrome settles.
// This fixed content crop is inside the terminal and excludes window borders.
const paintRect = { x: 12, y: 12, width: 400, height: 120 };
async function stableBlank(id) {
  await call('preparePaint', id);
  let previous;
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const geometry = await call('paintGeometry', id);
    const image = await win.webContents.capturePage(paintRect);
    const after = await call('paintGeometry', id);
    const key = JSON.stringify({ geometry, size: image.getSize() });
    const pixels = image.toBitmap();
    if (!image.isEmpty() && JSON.stringify(geometry) === JSON.stringify(after) &&
        previous?.key === key && previous.pixels.equals(pixels)) return { image, geometry };
    previous = { key, pixels };
    await sleep(50);
  }
  throw new Error('Blank terminal crop did not reach stable DPI, layout and pixels');
}
async function inputUntil(id, predicate, message) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const entries = await call('input', id);
    if (predicate(entries)) return entries;
    await sleep(30);
  }
  throw new Error(`${message}: ${JSON.stringify(await call('input', id))}`);
}
async function runRenderer(renderer) {
  const result = { requested: renderer, status: 'PASS', checks: [] };
  report.renderers.push(result);
  try {
    result.surface = await call('create', 'active', renderer);
    if (renderer === 'webgl' && result.surface.actual !== 'webgl') {
      result.status = 'BLOCKED'; result.reason = 'Production adapter fell back to DOM; WebGL was not exercised';
      if (report.status !== 'FAIL') report.status = 'BLOCKED'; return;
    }
    assert.equal(result.surface.actual, renderer);
    const blank = await stableBlank('active');
    await call('visual', 'active');
    result.unicodeProvider = '6';
    const beforePixels = blank.image.toBitmap();
    result.paintGeometry = { rectangle: paintRect, ...blank.geometry, imageSize: blank.image.getSize() };
    writeFileSync(join(output, `${renderer}-blank.png`), blank.image.toPNG());
    let changedPixels = 0;
    const paintDeadline = Date.now() + 3000;
    // capturePage makes a hidden page capturable; DOM's first captured frame can
    // predate xterm's visibility notification. Wait for actual pixels, bounded.
    while (Date.now() < paintDeadline && changedPixels <= 100) {
      const painted = await win.webContents.capturePage(paintRect);
      writeFileSync(join(output, `${renderer}-paint.png`), painted.toPNG());
      const afterPixels = painted.toBitmap();
      assert.deepEqual(await call('paintGeometry', 'active'), blank.geometry, 'Terminal geometry changed during paint comparison');
      assert.deepEqual(painted.getSize(), blank.image.getSize(), 'Capture crop size changed');
      assert.equal(beforePixels.length, afterPixels.length, 'Capture dimensions changed');
      changedPixels = 0;
      for (let pixel = 0; pixel < beforePixels.length; pixel += 4) {
        if (beforePixels.readUInt32LE(pixel) !== afterPixels.readUInt32LE(pixel)) changedPixels++;
      }
      if (changedPixels <= 100) await sleep(50);
    }
    assert(changedPixels > 100, `Writing text did not change enough captured pixels: ${changedPixels}`);
    result.changedPixels = changedPixels;
    await screenshot(`${renderer}-visual`);
    await call('write', 'active', '\x1b[?25h');
    result.checks.push('Unicode 6 cell widths, combining glyphs, truecolor, carriage-return redraw, actual raster changed from blank');
    await call('appearance', 'active');
    result.checks.push('Production search selects exact sentinel; dark/light theme, font size and contrast updates');
    await call('input', 'active', true);
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'A' });
    win.webContents.sendInputEvent({ type: 'char', keyCode: 'a' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'A' });
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await inputUntil('active', (entries) => entries.map((x) => x.data).join('') === 'a\r', 'Native keyboard events');
    await call('input', 'active', true);
    await call('write', 'active', '\x1b[?2004h');
    await call('paste', 'active', '中文\nsecond');
    assert.equal((await call('input', 'active', true)).map((x) => x.data).join(''), '\x1b[200~中文\rsecond\x1b[201~');
    await call('write', 'active', '\x1b[?1000h\x1b[?1006h');
    const point = await call('mousePoint', 'active');
    win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
    await inputUntil('active', (entries) => entries.some((x) => /^\x1b\[<0;\d+;\d+M$/.test(x.data)), 'SGR mouse press');
    await call('write', 'active', '\x1b[?1000l\x1b[?1006l');
    await call('input', 'active', true);
    await call('write', 'active', '\x1b[6n\x1b]10;?\x07');
    assert.deepEqual(await call('input', 'active'), [], 'Browser must not emit protocol replies owned by main');
    result.checks.push('Chromium keyboard and SGR mouse events, bracketed Unicode paste, main-only protocol reply ownership');
    result.resized = await call('resize', 'active');
    result.checks.push('Production fit addon resize and continued output');
    await call('create', 'reference', 'dom');
    await call('activate', 'reference');
    await call('input', 'active', true);
    await call('paste', 'reference', 'SESSION-B');
    assert.deepEqual(await call('input', 'active'), [], 'Inactive session received input');
    assert.equal((await call('input', 'reference', true)).map((x) => x.data).join(''), 'SESSION-B');
    await call('activate', 'active');
    result.checks.push('Two adapter sessions keep input separate across visibility switch');
    // Use a fresh reference: native/paste input initializes browser cursor state
    // independently of the PTY output stream being compared below.
    await call('create', 'oracle', 'dom');
    await call('activate', 'active');
    const cases = [
      ['normal', 'start\r\n\x1b[31m中文\x1b[0m\x1b[4;7H\x1b7\x1b[2;2Hstatus', '\x1b8!'],
      ['alternate', 'normal\x1b[?1049h\x1b[2J\x1b[H\x1b[2;6r\x1b[3;4Halt\x1b[?100', '6h!\x1b[?1049l\r\nDONE'],
      ['parser-tail', 'hello\x1b]0;split', '-title\x07\x1b[38;2;11;22;33mTAIL'],
    ];
    for (const [name, prefix, suffix] of cases) {
      const mirror = new TerminalMirror(80, 24, 100);
      try {
        mirror.write(prefix);
        const snapshot = await mirror.snapshot(100, 2000);
        await call('write', 'oracle', '\x1bc' + prefix);
        await call('restore', 'active', encode(snapshot));
        await call('write', 'active', suffix);
        await call('write', 'oracle', suffix);
        assert.deepEqual(await call('state', 'active'), await call('state', 'oracle'), `Headless checkpoint continuation: ${name}`);
      } finally { mirror.dispose(); }
    }
    result.checks.push('Headless-to-browser checkpoint continuation: cell content/width/color/style, cursor, modes, both buffers, parser tail');
    await screenshot(`${renderer}-replay`);
    if (renderer === 'webgl') {
      result.contextLoss = await call('loseContext', 'active');
      if (result.contextLoss.status === 'BLOCKED') { result.status = 'BLOCKED'; if (report.status !== 'FAIL') report.status = 'BLOCKED'; }
      else result.checks.push('Real WEBGL_lose_context followed by production DOM fallback and continued paint');
    }
    console.log(`[terminal-electron] ${renderer}: ${result.status} (${result.checks.length} checks)`);
  } catch (error) {
    result.status = 'FAIL'; result.error = error.stack ?? String(error);
    report.status = 'FAIL';
    try { await screenshot(`${renderer}-failure`); } catch { /* Preserve the original assertion. */ }
    console.error(`[terminal-electron] ${renderer}: ${result.error}`);
  } finally { await call('dispose'); }
}
function key(keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}
async function dialogUntil(predicate, message) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = await call('agentDialogState');
    if (predicate(state)) return state;
    await sleep(30);
  }
  throw new Error(`${message}: ${JSON.stringify(await call('agentDialogState'))}`);
}
async function dialogClick(label) {
  const point = await call('agentDialogPoint', label);
  win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
}
function typeText(text) {
  for (const char of text) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: char.toUpperCase() });
    win.webContents.sendInputEvent({ type: 'char', keyCode: char });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: char.toUpperCase() });
  }
}
async function runDialogUi() {
  const result = { status: 'PASS', checks: [] };
  report.dialogUi = result;
  const accelerator = [process.platform === 'darwin' ? 'meta' : 'control'];
  try {
    await call('agentDialogMount');
    await dialogUntil(state => state.terminalReady && state.replayCalls > 0, 'Agent terminal replay did not reveal');
    win.webContents.focus();
    await call('agentDialogFocus', 'terminal');
    key('ESC');
    await dialogUntil(state => state.inputs.join('') === '\x1b', 'Escape did not reach terminal transport');
    await sleep(50);
    assert.equal((await call('agentDialogState')).closeCalls, 0, 'Terminal Escape dismissed Agent dialog');
    key('F', accelerator);
    await dialogUntil(state => state.searchFocused, 'Ctrl/Cmd+F did not focus production search input');
    typeText('needle');
    let state = await dialogUntil(value => /^\d\/3$/.test(value.counter), 'Search result counter did not report all matches');
    assert.equal(state.nextDisabled, false); assert.equal(state.previousDisabled, false);
    const first = Number(state.counter.split('/')[0]);
    await dialogClick('Next match');
    state = await dialogUntil(value => value.counter === `${first % 3 + 1}/3`, 'Next match did not advance result counter');
    await dialogClick('Previous match');
    await dialogUntil(value => value.counter === `${first}/3`, 'Previous match did not restore result counter');
    await dialogClick('Match case');
    await dialogUntil(value => /^\d\/2$/.test(value.counter), 'Case-sensitive search did not exclude uppercase match');
    await call('agentDialogFocus', 'search');
    // Synthetic Cmd+A does not reliably invoke the native Edit menu on macOS.
    win.webContents.selectAll();
    await dialogUntil(value => value.querySelected, 'Search query was not selected for replacement');
    typeText('absent');
    state = await dialogUntil(value => value.query === 'absent' && value.counter === 'No matches', 'No-match search did not update UI');
    assert.equal(state.nextDisabled, true); assert.equal(state.previousDisabled, true);
    key('ESC');
    state = await dialogUntil(value => !value.search && value.terminalFocused, 'Search Escape did not close search and restore terminal focus');
    assert.equal(state.closeCalls, 0); assert.equal(state.dialog, true);
    assert.deepEqual(state.inputs, ['\x1b'], 'Search input or Escape leaked into the PTY');
    result.checks.push('Real AgentTerminalDialog Escape reaches transport once without dismissal; Ctrl/Cmd+F focuses search');
    result.checks.push('Production search counter, native next/previous and match-case buttons, no-match disabled controls');
    result.checks.push('Search Escape only closes search, restores xterm focus and does not leak input');
    await dialogClick('Close');
    state = await dialogUntil(value => !value.dialog && value.detachCalls === 1, 'Close button did not unmount and detach terminal');
    assert.equal(state.closeCalls, 1);
    result.checks.push('Dialog close button unmounts the real terminal and detaches output exactly once');
    await call('agentDialogDispose');
    await call('agentDialogMount', 'task');
    await call('agentDialogFocus', 'task');
    key('ESC');
    state = await dialogUntil(value => !value.dialog, 'Shared task dialog lost normal Escape dismissal');
    assert.equal(state.closeCalls, 1);
    result.checks.push('Shared task dialog retains normal Escape dismissal');
    console.log(`[terminal-electron] Agent dialog UI: PASS (${result.checks.length} checks)`);
  } catch (error) {
    result.status = report.status = 'FAIL'; result.error = error.stack ?? String(error);
    try { await screenshot('agent-dialog-failure'); } catch { /* Preserve assertion. */ }
    console.error(`[terminal-electron] Agent dialog UI: ${result.error}`);
  } finally { await call('agentDialogDispose'); }
}
app.whenReady().then(async () => {
  win = new BrowserWindow({ show: false, width: 1100, height: 760,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.webContents.on('render-process-gone', (_event, details) => finish(new Error(`Renderer exited: ${JSON.stringify(details)}`)));
  win.webContents.on('console-message', (event) => { if (event.level === 'error') console.error(event.message); });
  await win.loadFile(join(profile, 'index.html'));
  report.environment.gpuFeatures = app.getGPUFeatureStatus();
  for (const renderer of ['dom', 'webgl']) await runRenderer(renderer);
  await runDialogUi();
  finish();
}).catch(finish);
