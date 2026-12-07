// Fixture-only API; this module is never included in the shipping application.
import '@xterm/xterm/css/xterm.css';
import { BrowserXtermAdapter } from '../../src/renderer/terminal/xterm-adapter';
import { captureXtermSnapshotState, type XtermSnapshotState } from '../../src/shared/terminal/xterm-snapshot-state';
import { agentDialogApi } from './agent-dialog-renderer';

const sessions = new Map<string, { adapter: BrowserXtermAdapter; host: HTMLDivElement; input: Array<{ data: string; encoding: string }> }>();
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
function get(id: string) {
  const session = sessions.get(id);
  if (!session) throw new Error(`Missing fixture terminal ${id}`);
  return session;
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function surface(id: string) {
  const { adapter, host } = get(id);
  // This version-sensitive inspection belongs only to the test fixture. Checking
  // a requested setting would silently count the adapter's DOM fallback as WebGL.
  const renderer = (adapter as unknown as { webgl?: { _renderer?: { _gl?: WebGL2RenderingContext } } }).webgl?._renderer;
  const gl = renderer?._gl;
  const debug = gl?.getExtension('WEBGL_debug_renderer_info');
  return { actual: gl && !gl.isContextLost() ? 'webgl' : 'dom',
    domRows: host.querySelectorAll('.xterm-rows > div').length,
    canvases: host.querySelectorAll('canvas').length,
    devicePixelRatio: window.devicePixelRatio,
    glVersion: gl?.getParameter(gl.VERSION), glRenderer: gl?.getParameter(gl.RENDERER),
    glUnmaskedRenderer: debug && gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL) };
}
async function write(id: string, data: string) {
  await new Promise<void>((done) => get(id).adapter.terminal.write(data, done));
}
function state(id: string) {
  const term = get(id).adapter.terminal;
  const buffer = term.buffer.active;
  return { cols: term.cols, rows: term.rows, type: buffer.type, x: buffer.cursorX, y: buffer.cursorY,
    lines: Array.from({ length: term.rows }, (_, y) => {
      const line = buffer.getLine(buffer.baseY + y);
      return { wrapped: line?.isWrapped, cells: Array.from({ length: term.cols }, (_, x) => {
        const cell = line?.getCell(x);
        return [cell?.getChars(), cell?.getWidth(), cell?.getFgColorMode(), cell?.getFgColor(),
          cell?.getBgColorMode(), cell?.getBgColor(), cell?.isBold(), cell?.isItalic(), cell?.isUnderline(), cell?.isInverse()];
      }) };
    }), continuation: captureXtermSnapshotState(term) };
}

const api = {
  ...agentDialogApi,
  async create(id: string, renderer: 'dom' | 'webgl') {
    const host = document.createElement('div'); host.className = 'host';
    document.getElementById('terminal')!.append(host);
    const adapter = new BrowserXtermAdapter({ fontFamily: 'monospace', fontSize: 14, lineHeight: 1.2,
      themeId: undefined, renderer, windowsBuild: null, openLink() {} });
    const input: Array<{ data: string; encoding: string }> = [];
    sessions.set(id, { adapter, host, input });
    adapter.onInput((data, encoding) => input.push({ data, encoding }));
    adapter.open(host); adapter.terminal.resize(80, 24); adapter.terminal.focus();
    await frame();
    return surface(id);
  },
  async activate(id: string) {
    for (const [key, session] of sessions) session.host.style.display = key === id ? 'block' : 'none';
    get(id).adapter.terminal.focus(); await frame();
  },
  write, state, surface,
  async preparePaint(id: string) {
    await document.fonts.ready;
    await write(id, '\x1b[?25l');
    await frame();
  },
  paintGeometry(id: string) {
    const rect = get(id).host.querySelector('.xterm-screen')!.getBoundingClientRect();
    return { devicePixelRatio: window.devicePixelRatio, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  },
  input(id: string, clear = false) { const input = get(id).input.slice(); if (clear) get(id).input.length = 0; return input; },
  paste(id: string, data: string) { get(id).adapter.terminal.paste(data); },
  async visual(id: string) {
    await write(id, '\x1bc\x1b[?25lA中e\u0301😀|\r\n\x1b[38;2;1;2;3mRGB\x1b[0m\r\nold\r\x1b[2KPASS');
    const term = get(id).adapter.terminal;
    const line = term.buffer.active.getLine(0)!;
    assert(line.getCell(1)!.getChars() === '中' && line.getCell(1)!.getWidth() === 2, 'CJK width');
    assert(line.getCell(3)!.getChars() === 'e\u0301' && line.getCell(3)!.getWidth() === 1, 'Combining character width');
    // Iris currently uses xterm's default Unicode 6 provider. Its emoji width is
    // one cell; modern emoji shaping is a separate manual compatibility check.
    assert(term.unicode.activeVersion === '6', `Review Unicode contract for provider ${term.unicode.activeVersion}`);
    assert(line.getCell(4)!.getChars() === '😀' && line.getCell(4)!.getWidth() === 1, 'Unicode 6 emoji width');
    assert(line.getCell(5)!.getChars() === '|', 'Unicode alignment');
    assert(term.buffer.active.getLine(1)!.getCell(0)!.getFgColor() === 0x010203, 'Truecolor');
    assert(term.buffer.active.getLine(2)!.translateToString(true) === 'PASS', 'Carriage return erase redraw');
    assert(get(id).adapter.search.findNext('PASS', { caseSensitive: true }), 'Search did not find sentinel');
    assert(term.getSelection() === 'PASS', 'Search selected the wrong text');
    term.clearSelection(); get(id).adapter.search.clearDecorations();
    await frame();
    const info = surface(id);
    if (info.actual === 'dom') assert(get(id).host.querySelector('.xterm-rows')?.textContent?.includes('PASS'), 'DOM has painted output');
    else assert(info.canvases > 0, 'WebGL paint surface missing');
    return info;
  },
  async appearance(id: string) {
    const { adapter } = get(id);
    const original = adapter.terminal.options.theme?.foreground;
    adapter.updateAppearance({ themeId: 'saas-dark', fontFamily: 'monospace', fontSize: 16, lineHeight: 1.3 });
    await frame();
    assert(adapter.terminal.options.fontSize === 16 && adapter.terminal.options.lineHeight === 1.3, 'Font settings not applied');
    assert(adapter.terminal.options.theme?.foreground !== original, 'Theme foreground did not change');
    assert(adapter.terminal.options.minimumContrastRatio === 1, 'Dark theme contrast');
    adapter.updateAppearance({ themeId: 'paper', fontFamily: 'monospace', fontSize: 14, lineHeight: 1.2 });
    await frame();
    assert(adapter.terminal.options.minimumContrastRatio > 1, 'Light theme contrast');
  },
  async resize(id: string) {
    const { adapter, host } = get(id);
    const before = { cols: adapter.terminal.cols, rows: adapter.terminal.rows };
    host.style.width = '640px'; host.style.height = '320px'; adapter.fit.fit();
    await frame();
    assert(adapter.terminal.cols !== before.cols && adapter.terminal.rows !== before.rows, 'Fit must change dimensions');
    await write(id, '\r\nRESIZE-SENTINEL');
    assert(Array.from({ length: adapter.terminal.buffer.active.length }, (_, y) => adapter.terminal.buffer.active.getLine(y)?.translateToString(true)).join('\n').includes('RESIZE-SENTINEL'), 'Post-resize output');
    const after = { cols: adapter.terminal.cols, rows: adapter.terminal.rows };
    host.style.width = '100%'; host.style.height = '100%'; adapter.terminal.resize(80, 24);
    return after;
  },
  async restore(id: string, encoded: string) {
    const snapshot = JSON.parse(encoded, (_key, value) => value && value.$u32 ? new Uint32Array(value.$u32) : value) as {
      data: string; continuationState: XtermSnapshotState; parserTail: string;
    };
    const { adapter } = get(id);
    adapter.beginSynchronizedReplay();
    await write(id, snapshot.data);
    adapter.restoreState(snapshot.continuationState);
    await new Promise<void>((done) => adapter.endSynchronizedReplay(done));
    await write(id, snapshot.parserTail);
  },
  mousePoint(id: string) {
    const screen = get(id).host.querySelector('.xterm-screen')!.getBoundingClientRect();
    return { x: Math.round(screen.left + 24), y: Math.round(screen.top + 16) };
  },
  async loseContext(id: string) {
    const { adapter, host } = get(id);
    const gl = (adapter as unknown as { webgl?: { _renderer?: { _gl?: WebGL2RenderingContext } } }).webgl?._renderer?._gl;
    const extension = gl?.getExtension('WEBGL_lose_context');
    if (!extension) return { status: 'BLOCKED', reason: 'WEBGL_lose_context extension unavailable' };
    extension.loseContext();
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline && !host.querySelector('.xterm-rows')) await new Promise((done) => setTimeout(done, 50));
    assert(host.querySelector('.xterm-rows'), 'Context loss did not fall back to DOM');
    await write(id, '\r\nCONTEXT-RECOVERED'); await frame();
    assert(host.querySelector('.xterm-rows')?.textContent?.includes('CONTEXT-RECOVERED'), 'DOM fallback cannot paint continued output');
    return { status: 'PASS', surface: surface(id) };
  },
  dispose() { for (const session of sessions.values()) { session.adapter.dispose(); session.host.remove(); } sessions.clear(); },
};
(window as unknown as { terminalCompat: typeof api }).terminalCompat = api;
