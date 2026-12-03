// Production Chromium layout + native drag event routing + real order.txt IPC.
// Run after building: node scripts/smoke-launch.mjs . --section-drag
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');

exports.prepare = (profile) => {
  const projectRoot = join(profile, 'project');
  const base = join(projectRoot, '.iris', 'default');
  for (const folder of ['status', 'report', 'misc', 'issue/a/x', 'issue/a/y', 'issue/b/x', 'issue/b/y', 'issue/c']) {
    mkdirSync(join(base, folder), { recursive: true });
  }
  for (const section of ['a', 'b']) {
    writeFileSync(join(base, 'issue', section, 'note.md'), '---\ntitle: Drag smoke\nstatus: Todo\n---\nDocument inside section.\n');
  }
  return { projectRoot };
};

exports.verify = async (contents, fixture) => {
  const evaluate = (fn, ...args) => contents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const waitFor = async (check, label) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out: ${label}`);
  };
  const orderPath = (parent = '') => join(fixture.projectRoot, '.iris', 'default', 'issue', parent, 'order.txt');
  const readOrder = (parent = '') => {
    try { return readFileSync(orderPath(parent), 'utf8'); } catch { return null; }
  };
  const renderedOrder = (parent = '') => evaluate((parent) => {
    return [...document.querySelectorAll('[data-section-path]')]
      .map((el) => el.dataset.sectionPath)
      .filter((path) => path.split('/').slice(0, -1).join('/') === parent)
      .map((path) => path.split('/').at(-1));
  }, parent);
  await waitFor(() => evaluate(() => Boolean(document.querySelector('[data-section-path="c"]'))), 'lens tree');
  // The fresh isolated project may show the prompt-maintenance dialog. Dismiss
  // it through the normal UI before hit-testing the tree behind its overlay.
  await evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await waitFor(() => evaluate(() => !document.querySelector('[role="dialog"]')), 'startup dialog dismissal');
  await evaluate(() => {
    window.__irisSmokeDragEvents = [];
    for (const type of ['dragstart', 'dragenter', 'dragover', 'dragleave', 'drop', 'dragend', 'blur']) {
      window.addEventListener(type, (event) => {
        const entry = { type, target: event.target.outerHTML?.slice(0, 180), x: event.clientX, y: event.clientY };
        window.__irisSmokeDragEvents.push(entry);
        setTimeout(() => { entry.prevented = event.defaultPrevented; }, 0);
      }, true);
    }
  });
  contents.debugger.attach('1.3');
  const dragData = { items: [{ mimeType: 'application/x-iris-section', data: 'smoke' }], dragOperationsMask: 16 };
  const begin = async (source, target, side) => {
    const point = await evaluate((source, target, side) => {
      const row = document.querySelector(`[data-section-path="${source}"]`);
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
      const rect = document.querySelector(`[data-section-path="${target}"]`).getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: side === 'before' ? rect.top + 3 : rect.bottom - 3 };
    }, source, target, side);
    for (const type of ['dragEnter', 'dragOver']) {
      await contents.debugger.sendCommand('Input.dispatchDragEvent', { type, ...point, data: dragData });
    }
    return point;
  };
  const checkLine = async (path, side) => {
    const geometry = await evaluate(() => {
      const lines = document.querySelectorAll('[data-section-drop-side]');
      if (lines.length !== 1) return { count: lines.length, events: window.__irisSmokeDragEvents };
      const line = lines[0];
      const block = line.parentElement;
      const header = block.querySelector('[data-section-path]');
      const rect = line.getBoundingClientRect();
      const bounds = block.getBoundingClientRect();
      const head = header.getBoundingClientRect();
      return {
        count: lines.length, path: block.dataset.sectionBlock, side: line.dataset.sectionDropSide,
        center: (rect.top + rect.bottom) / 2, top: bounds.top, bottom: bounds.bottom,
        left: rect.left, headerLeft: head.left, headerBottom: head.bottom,
      };
    });
    assert.equal(geometry.count, 1, JSON.stringify(geometry));
    assert.equal(geometry.path, path);
    assert.equal(geometry.side, side);
    assert.ok(Math.abs(geometry.center - geometry[side === 'before' ? 'top' : 'bottom']) < 1);
    assert.ok(Math.abs(geometry.left - geometry.headerLeft) < 1);
    if (path === 'b') assert.ok(geometry.bottom > geometry.headerBottom + 20, 'expanded contents must be below the header');
  };
  const drop = async (point, names, parent = '') => {
    await contents.debugger.sendCommand('Input.dispatchDragEvent', { type: 'drop', ...point, data: dragData });
    await waitFor(async () => readOrder(parent) === names.map((name) => `${name}/\n`).join('') &&
      JSON.stringify(await renderedOrder(parent)) === JSON.stringify(names), 'saved and rendered sibling order');
    assert.equal(await evaluate(() => document.querySelectorAll('[data-section-drop-side]').length), 0);
  };
  try {
    let point = await begin('a', 'b', 'after');
    await checkLine('b', 'after');
    await drop(point, ['b', 'a', 'c']);

    point = await begin('c', 'b/x', 'after');
    await checkLine('b', 'after');
    await drop(point, ['b', 'c', 'a']);

    point = await begin('a/x', 'a/y', 'after');
    await checkLine('a/y', 'after');
    await drop(point, ['y', 'x'], 'a');

    point = await begin('a', 'b', 'before');
    await checkLine('b', 'before');
    await drop(point, ['a', 'b', 'c']);

    point = await begin('a', 'b', 'before');
    assert.equal(await evaluate(() => document.querySelectorAll('[data-section-drop-side]').length), 0);
    await contents.debugger.sendCommand('Input.dispatchDragEvent', { type: 'drop', ...point, data: dragData });
    assert.equal(readOrder(), 'a/\nb/\nc/\n');
    return { nativeDrops: 5, checked: ['expanded edges', 'nested hit routing', 'nested order', 'before edge', 'no-op', 'disk and UI order'] };
  } finally {
    contents.debugger.detach();
  }
};
