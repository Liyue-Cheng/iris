// npm run smoke:reading exercises the built application with a real filesystem
// watcher, sidebar, Markdown editor and CodeMirror. Test input and measurement
// use the public DOM. No editor stores, framework internals or save APIs.
const { mkdirSync, readFileSync, writeFileSync, statSync, promises: fs } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const assert = require('node:assert/strict');

const folder = '.iris/default/issue/';
const a = folder + 'a.md';
const b = folder + 'b.md';
const html = folder + 'source.html';
const draft = folder + 'draft.md';
const aTitle = '---\ntitle: Alpha\nstatus: Todo\n---\n\n';
const bText = '---\ntitle: Beta\nstatus: Todo\n---\n\nDocument B marker.\n\n[Review target](./a.md#review-target)\n\n[Missing target](./a.md#absent)\n';
const marker = n => 'Block A-' + String(n).padStart(3, '0');
const paragraphs = Array.from({length: 140}, (_, i) => {
  const number = i + 1;
  const line = marker(number) + ' ordinary reading example.';
  if (number % 7 !== 0) return line;
  // A reading point can sit inside a wrapped line. Keep every 32-character
  // neighborhood distinctive even in the long paragraphs near the end.
  return line + Array.from({length: 7}, (_, part) => ' ' + number + '/' + part + ' measures wrapped text.').join('');
});
const blocks = [...paragraphs];
blocks.splice(104, 0, '## Review target');
blocks.push('[Missing heading in this document](#absent)');
const aText = (body = blocks) => aTitle + body.join('\n\n') + '\n';
const htmlText = ['<!DOCTYPE html>', '<html><head><title>HTML sample</title></head><body>',
  ...paragraphs.map(text => '<p>' + text + '</p>'), '</body></html>'].join('\n');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.prepare = profile => {
  const project = join(profile, 'project');
  mkdirSync(dirname(join(project, a)), { recursive: true });
  writeFileSync(join(project, a), aText());
  writeFileSync(join(project, b), bText);
  writeFileSync(join(project, html), htmlText);
  writeFileSync(join(project, draft), '---\ntitle: Draft\nstatus: Todo\n---\n\nDraft paragraph.\n');
  return { project };
};

// This function runs in Chromium. All positions are measured in CSS pixels.
function installProbe() {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  async function settle(count = 5) { for (let i = 0; i < count; i++) await frame(); }
  async function until(read, label) {
    const deadline = performance.now() + 6500;
    let value;
    do {
      value = read();
      if (value) return value;
      await frame();
    } while (performance.now() < deadline);
    throw new Error('Timed out waiting for ' + label);
  }
  const visible = el => el.checkVisibility({opacityProperty: true, visibilityProperty: true});
  const rendered = () => [...document.querySelectorAll('.doc-view')].find(visible);
  const rich = () => rendered()?.querySelector('.crepe-host .ProseMirror');
  const source = () => rendered()?.querySelector('.cm-host .cm-scroller');
  const scroller = () => source() || rendered()?.querySelector('.crepe-host');
  const lines = () => [...rendered().querySelectorAll(source()
    ? '.cm-host .cm-line' : '.crepe-host .ProseMirror :is(p,h2,.cm-line)')];
  function bounds(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects()[0] ?? el.getBoundingClientRect();
  }
  function find(label) {
    return lines().find(el => el.textContent.startsWith(label));
  }
  function point(label) {
    const scroll = scroller();
    const el = find(label);
    const y = scroll.getBoundingClientRect().top;
    const firstVisible = lines().find(line => line.textContent.trim() && bounds(line).bottom > y);
    return { top: scroll.scrollTop, height: scroll.scrollHeight, first: firstVisible?.textContent.slice(0, 36),
      offset: el ? bounds(el).top - y : null, limit: scroll.clientHeight, width: rich()?.clientWidth,
      editorFocused: scroll.contains(document.activeElement), dirty: Boolean(document.querySelector('.doc-view .lucide-pencil')),
      activeSourceLine: source()?.querySelector('.cm-line.cm-activeLine')?.textContent };
  }
  async function open(path, title, mode) {
    const button = await until(() => document.querySelector('button[aria-label="' + CSS.escape(path) + '"]'), path);
    button.click();
    await waitForTitle(title);
    const views = {source, rich, preview: () => document.querySelector('.doc-view iframe')};
    await until(views[mode], title + ' in ' + mode);
    await settle(4);
  }
  async function waitForTitle(title) {
    await until(() => [...(rendered()?.querySelectorAll('input') ?? [])].some(el => el.value === title), title);
    await settle(3);
  }
  async function toggleMode(to) {
    const selector = to === 'source' ? '.lucide-code-xml' : '.lucide-eye';
    const icon = document.querySelector('.doc-view ' + selector);
    if (!icon) throw new Error('Could not find the mode control for ' + to);
    icon.closest('button').click();
    await until(to === 'source' ? source : rich, to);
    await settle();
  }
  // The wheel represents user intent. The scrollTop assignment supplies the
  // scroll delta normally performed by the browser for a native wheel gesture.
  function claim() { scroller().dispatchEvent(new WheelEvent('wheel', {bubbles: true, deltaY: 80})); }
  async function bottom() {
    claim();
    scroller().scrollTop = scroller().scrollHeight;
    await settle(6);
    const first = point('').first;
    if (!first?.startsWith('Block A-')) throw new Error('Missing bottom-of-document sample: ' + first);
    const label = first.slice(0, 11);
    return { label, ...point(label) };
  }
  async function seek(label, {fromSeparator = false} = {}) {
    claim();
    const scroll = scroller();
    if (!find(label)) {
      // Both source mode and long embedded CodeMirror blocks virtualize
      // offscreen lines. Use only scrolling and the currently rendered rows.
      scroll.scrollTop = 0;
      await settle(2);
      while (!find(label) && scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1) {
        scroll.scrollTop += Math.floor(scroll.clientHeight * 0.75);
        await settle(2);
      }
    }
    const el = find(label);
    if (!el) throw new Error('Missing reading sample ' + label);
    let target = bounds(el).top + 3;
    if (fromSeparator) {
      // Put the midpoint of the preceding empty Markdown line at the top.
      const blank = el.previousElementSibling;
      if (!blank?.matches('.cm-line') || blank.textContent.trim()) throw new Error('Missing empty source line');
      const box = blank.getBoundingClientRect();
      target = box.top + box.height / 2;
    }
    scroll.scrollTop += target - scroll.getBoundingClientRect().top;
    await settle();
    return point(label);
  }
  async function link(fragment) {
    const anchor = [...rich().querySelectorAll('a[href]')].find(el => el.getAttribute('href').endsWith('#' + fragment));
    if (!anchor) throw new Error('Link missing: ' + fragment);
    anchor.click();
    await until(() => rich()?.textContent.includes('Block A-001'), 'link destination');
    await settle(15);
  }
  function style(name, text) {
    let tag = document.getElementById(name);
    if (!tag) {
      tag = document.createElement('style');
      tag.id = name;
      document.head.appendChild(tag);
    }
    tag.textContent = text;
  }
  async function waitForMedia(height) {
    await until(() => [...rich().querySelectorAll('img')].some(image => image.naturalHeight === height),
      'decoded ' + height + 'px image');
    await until(() => rich().querySelector('.mermaid-preview svg'), 'Mermaid preview');
    await settle(5);
  }
  let stopPaintProbe;
  function watchPaint(mode, label, highlightedCode, richScope) {
    // Paint-only instrumentation. CSS Highlights follow document ranges
    // without inserting spans or mutating either editor's managed DOM.
    const scope = mode === 'rich' ? '.crepe-host .ProseMirror' + richScope : '.cm-host .cm-content';
    const selector = scope + (mode === 'rich' ? ' :is(p,h2,.cm-line)' : ' > .cm-line');
    style('reading-paint', '.crepe-host .ProseMirror :is(p,h2,.cm-line), .cm-host .cm-content > .cm-line { background: rgb(0,150,240) !important }' +
      selector + ' { background: rgb(240,0,240) !important }' +
      '.crepe-host :is(.milkdown-code-block-placeholder,.preview-panel .preview:not(:has(*)))' +
      ' { background: rgb(240,120,0) !important }' +
      (highlightedCode ? scope + ' .cm-line:not(:has(span)) { background: rgb(160,240,160) !important }' : '') +
      ' ::highlight(reading-goal) { background-color: rgb(0,240,0); color: black }');
    function mark() {
      const ranges = [];
      for (const line of document.querySelectorAll(selector)) {
        if (!line.textContent.startsWith(label)) continue;
        const range = document.createRange();
        range.selectNodeContents(line);
        ranges.push(range);
      }
      // CodeMirror can replace syntax spans inside a reused line element.
      CSS.highlights.set('reading-goal', new Highlight(...ranges));
    }
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(document.body, {subtree: true, childList: true, characterData: true});
    const trace = [];
    const destinationOffsets = [];
    let frameId;
    const started = performance.now();
    function sample() {
      const displayed = rendered();
      const editor = displayed?.querySelector(scope);
      let view = scroller()?.querySelector('p,.cm-line') ? 'previous' : 'empty';
      if (view === 'previous' && displayed.dataset.docFrame === 'retained') {
        view = 'retained@' + Math.round(scroller().scrollTop);
      }
      if (editor && visible(editor)) {
        const at = point(label);
        view = (at.first || 'no text').slice(0, 18) + '@' + Math.round(at.top);
        destinationOffsets.push(at.offset);
      }
      if ([...document.querySelectorAll('.doc-view')].filter(visible).length > 1) view = 'overlap';
      if (displayed?.dataset.docFrame === 'retained' && !displayed.inert) view = 'interactive old frame';
      const last = trace.at(-1);
      if (view === last?.view) last.frames++;
      else trace.push({view, frames: 1, ms: Math.round(performance.now() - started)});
      frameId = requestAnimationFrame(sample);
    }
    frameId = requestAnimationFrame(sample);
    stopPaintProbe = () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
      const viewportTop = scroller().getBoundingClientRect().top;
      const width = innerWidth;
      style('reading-paint', '');
      CSS.highlights.delete('reading-goal');
      return {trace, destinationOffsets, viewportTop, width};
    };
  }
  async function quickReturn(a, b) {
    const click = path => document.querySelector('button[aria-label="' + CSS.escape(path) + '"]').click();
    click(a); await frame(); click(b); await frame(); click(a);
    await waitForTitle('Alpha');
    await until(rich, 'rapid navigation destination');
    await settle(8);
  }
  window.readingSmoke = { open, toggleMode, seek, point, link, style, settle, bottom, waitForTitle, waitForMedia,
    watchPaint, stopPaint: () => stopPaintProbe(), quickReturn };
}

exports.verify = async (contents, {project}) => {
  await contents.executeJavaScript('(' + installProbe.toString() + ')()');
  // A fresh project can offer to create AGENTS.md. Dismiss that modal
  // before measuring what the reader actually sees in the editor.
  await contents.executeJavaScript(`(async () => {
    const dialog = document.querySelector('[role=dialog],[role=alertdialog]');
    if (!dialog) return;
    const cancel = [...dialog.querySelectorAll('button')].find(el => /^(取消|Cancel)$/i.test(el.textContent.trim()));
    if (!cancel) throw new Error('Unexpected dialog over the editor: ' + dialog.innerText);
    cancel.click();
    for (let i = 0; i < 90 && dialog.isConnected; i++) await new Promise(requestAnimationFrame);
    if (dialog.isConnected) throw new Error('Initialization dialog still covers the editor');
  })()`);
  const run = (method, ...args) => contents.executeJavaScript(
    'window.readingSmoke[' + JSON.stringify(method) + '](...' + JSON.stringify(args) + ')');
  const openA = (mode = 'rich') => run('open', a, 'Alpha', mode);
  const openB = () => run('open', b, 'Beta', 'rich');
  const at = (n) => run('point', marker(n));
  const readAt = (n) => run('seek', marker(n));
  const paintResults = [];
  async function verifyFirstPaint(name, mode, label, action, {
    sameDocument = false, highlightedCode = false, richScope = ':has(> p:nth-of-type(100))',
  } = {}) {
    await run('watchPaint', mode, label, highlightedCode, richScope);
    const painted = [];
    let baselineArrived;
    const baseline = new Promise(resolve => { baselineArrived = resolve; });
    // Both marker colors have red == blue, so native bitmap channel order
    // (RGBA/BGRA) does not affect the check. The previous document is blue
    // during these same-pane transitions; a frame with neither body is blank.
    contents.beginFrameSubscription(false, image => {
      const {width, height} = image.getSize();
      const data = image.toBitmap();
      const stride = data.length / height;
      let body = false;
      let previous = false;
      let goalY = null;
      let placeholder = false;
      let unhighlighted = false;
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 8) {
          const i = y * stride + x * 4;
          const pink = data[i] === 240 && data[i + 1] === 0 && data[i + 2] === 240;
          const green = data[i] === 0 && data[i + 1] === 240 && data[i + 2] === 0;
          if (data[i + 1] === 150 && ((data[i] === 0 && data[i + 2] === 240) ||
              (data[i] === 240 && data[i + 2] === 0))) previous = true;
          if (pink || green) body = true;
          if (green && goalY === null) goalY = y;
          if (data[i] === 160 && data[i + 1] === 240 && data[i + 2] === 160) unhighlighted = true;
          if (data[i + 1] === 120 && ((data[i] === 0 && data[i + 2] === 240) ||
              (data[i] === 240 && data[i + 2] === 0))) placeholder = true;
        }
      }
      painted.push({width, goalY, body, previous, placeholder, unhighlighted});
      if (sameDocument ? goalY !== null : previous && !body) baselineArrived();
    });
    let info;
    let intended;
    try {
      await Promise.race([baseline, pause(2000)]);
      assert.ok(painted.some(f => sameDocument ? f.goalY !== null : f.previous && !f.body),
        'Could not acquire previous surface: ' + name);
      painted.length = 0;
      await action();
      intended = await run('point', label);
      // A static final page may stop submitting compositor frames. Paint a
      // tiny unrelated element so delivery can be distinguished from hiding.
      await run('style', 'reading-tick', ':root { outline: 1px solid #555 }');
      await run('settle', 6);
      await run('style', 'reading-tick', '');
    } finally {
      contents.endFrameSubscription();
      info = await run('stopPaint');
    }
    // The expected line can be partially clipped against the scroll edge.
    const wanted = info.viewportTop + Math.max(0, intended.offset);
    const offsets = painted.filter(f => f.body).map(f =>
      f.goalY === null ? null : Math.round(f.goalY * info.width / f.width - wanted));
    const blank = painted.filter(f => !f.body && !f.previous).length;
    const placeholders = painted.filter(f => f.placeholder).length;
    const unhighlighted = painted.filter(f => f.unhighlighted).length;
    const ok = offsets.length > 0 && info.destinationOffsets.length > 0 && intended.offset !== null && !blank && !placeholders && !unhighlighted &&
      offsets.every(delta => delta !== null && Math.abs(delta) <= 3) &&
      info.destinationOffsets.every(y => y !== null && Math.abs(y - intended.offset) <= 2) &&
      info.trace.every(sample => !['interactive old frame', 'empty', 'overlap'].includes(sample.view));
    paintResults.push({name, ok, blank, placeholders, unhighlighted, offsets, trace: info.trace});
  }
  const pathA = join(project, a);
  const pathB = join(project, b);
  const pathHtml = join(project, html);
  const modifiedAt = path => statSync(path, {bigint: true}).mtimeNs;
  const bTime = modifiedAt(pathB);
  const htmlTime = modifiedAt(pathHtml);
  let expected = aText();
  let aTime = modifiedAt(pathA);
  function unchanged() {
    assert.equal(readFileSync(pathA, 'utf8'), expected, 'Reading changed Alpha');
    assert.equal(readFileSync(pathB, 'utf8'), bText, 'Reading changed Beta');
    assert.equal(modifiedAt(pathA), aTime, 'Reading rewrote Alpha');
    assert.equal(modifiedAt(pathB), bTime, 'Reading rewrote Beta');
    assert.equal(readFileSync(pathHtml, 'utf8'), htmlText, 'Reading changed HTML');
    assert.equal(modifiedAt(pathHtml), htmlTime, 'Reading rewrote HTML');
  }
  function writeExpected(text) {
    unchanged();
    expected = text;
    writeFileSync(pathA, expected);
    aTime = modifiedAt(pathA);
  }
  const rewrite = body => writeExpected(aText(body));
  function aligned(position, before, description) {
    assert.ok(position.offset !== null && Math.abs(position.offset - before.offset) <= 18,
      description + ' expected ' + JSON.stringify(before) + ', saw ' + JSON.stringify(position));
  }
  function checkOrdinaryVisit(position, start, description) {
    aligned(position, start, description);
    assert.equal(position.editorFocused, false, description + ' unexpectedly focused the editor');
    assert.equal(position.dirty, false, description + ' marked the document as edited');
  }
  const richTarget = 80;
  const sourceTarget = 57;
  await openA();
  const richStart = await readAt(richTarget);
  assert.ok(richStart.top > 500 && Math.abs(richStart.offset) < 8, 'Rich starting point');
  // Bound one real read to 250 ms to force multiple frames while the
  // destination is unavailable. Only this isolated fixture file is delayed.
  async function delayedOpen(fixturePath, openDoc) {
    const original = fs.open;
    let delayed = false;
    fs.open = async function (path, ...args) {
      if (!delayed && typeof path === 'string' && resolve(path) === fixturePath && args[0] === 'r') {
        delayed = true;
        await pause(250);
      }
      return original.call(this, path, ...args);
    };
    try {
      await openDoc();
      assert.ok(delayed, 'Expected to observe the fixture read');
    } finally {
      fs.open = original;
    }
  }
  for (let i = 1; i <= 10; i++) {
    await openB();
    if (i === 1) {
      await verifyFirstPaint('rich reopen during slow read', 'rich', marker(richTarget), () => delayedOpen(pathA, openA));
      const result = paintResults.at(-1);
      const held = result.trace.filter(sample => sample.view.startsWith('retained@'));
      result.ok &&= held.length === 1 && held[0].frames >= 2;
    } else await openA();
    checkOrdinaryVisit(await at(richTarget), richStart, 'Rich round trip ' + i);
  }
  const thumb = await contents.executeJavaScript(`(() => {
    const scroller = document.querySelector('[data-doc-frame="presented"] .crepe-host');
    const box = scroller.getBoundingClientRect();
    const scale = scroller.clientHeight / scroller.scrollHeight;
    return { x: Math.round(box.right - 5), y: Math.round(box.top + (scroller.scrollTop + scroller.clientHeight / 2) * scale) };
  })()`);
  contents.sendInputEvent({type: 'mouseMove', ...thumb});
  contents.sendInputEvent({type: 'mouseDown', ...thumb, button: 'left', clickCount: 1});
  contents.sendInputEvent({type: 'mouseMove', x: thumb.x, y: thumb.y + 65, modifiers: ['leftButtonDown']});
  contents.sendInputEvent({type: 'mouseUp', x: thumb.x, y: thumb.y + 65, button: 'left', clickCount: 1});
  await run('settle', 6);
  const dragged = await at(richTarget);
  assert.ok(dragged.top > richStart.top + 100, 'Scrollbar drag was pulled back: ' + JSON.stringify(dragged));
  await openB(); await openA();
  assert.ok(Math.abs((await at(richTarget)).top - dragged.top) <= 2, 'Lost position after scrollbar drag');
  await readAt(richTarget);
  await run('toggleMode', 'source');
  assert.ok((await at(1)).top <= 1, 'First source visit starts at top');
  const sourceStart = await readAt(sourceTarget);
  assert.ok(sourceStart.top > 500 && Math.abs(sourceStart.offset) < 8, 'Source starting point');
  for (let i = 1; i <= 10; i++) {
    await openB();
    if (i === 1) await verifyFirstPaint('source reopen', 'source', marker(sourceTarget), () => openA('source'));
    else await openA('source');
    const restored = await at(sourceTarget);
    checkOrdinaryVisit(restored, sourceStart, 'Source round trip ' + i);
    assert.ok(!restored.activeSourceLine?.startsWith(marker(sourceTarget)), 'Restoration moved the source caret');
  }
  unchanged();
  const belowBlank = await run('seek', marker(sourceTarget), {fromSeparator: true});
  assert.ok(belowBlank.offset > 0 && belowBlank.offset < 24, 'Expected a partially visible empty line');
  await openB(); rewrite(['Temporary prefix', ...blocks]);
  await verifyFirstPaint('source after insert above a blank line', 'source', marker(sourceTarget), () => openA('source'));
  const reopenedBlank = await at(sourceTarget);
  assert.ok(reopenedBlank.offset !== null && Math.abs(reopenedBlank.offset - belowBlank.offset) <= 2,
    'Lost the first readable line below a paragraph separator: ' + JSON.stringify(reopenedBlank));
  await readAt(sourceTarget);
  await openB();
  const prefixed = [...Array.from({length: 20}, (_, i) => 'Inserted paragraph ' + i + '.'), ...blocks];
  rewrite(prefixed);
  await verifyFirstPaint('source after insert', 'source', marker(sourceTarget), () => openA('source'));
  aligned(await at(sourceTarget), sourceStart, 'External insert / source');
  await verifyFirstPaint('rich after insert', 'rich', marker(richTarget), () => run('toggleMode', 'rich'));
  aligned(await at(richTarget), richStart, 'External insert / rich');
  await openB();
  await verifyFirstPaint('rapid reopen', 'rich', marker(richTarget), () => run('quickReturn', a, b));
  await openB();
  await verifyFirstPaint('explicit fragment', 'rich', 'Review target', () => run('link', 'review-target'));
  const fragment = await run('point', 'Review target');
  assert.ok(fragment.offset !== null && fragment.offset >= -5 && fragment.offset < fragment.limit / 2,
    'Explicit link landed away from heading: ' + JSON.stringify(fragment));
  await openB();
  await verifyFirstPaint('missing fragment', 'rich', 'Inserted paragraph 0.', () => run('link', 'absent'));
  assert.ok((await at(1)).top <= 1, 'Unknown fragment opens a new document at its start');
  const beforeMissing = await readAt(richTarget);
  await run('link', 'absent');
  aligned(await at(richTarget), beforeMissing, 'Unknown fragment inside the current document');

  // Wait for the changed header to reach React before checking the body. A
  // stale renderer that had not received its watcher event would otherwise pass.
  for (const title of ['Revised Alpha', 'Alpha']) {
    const reload = async () => {
      writeExpected(expected.replace(/^title: .+$/m, 'title: ' + title));
      await run('waitForTitle', title);
    };
    if (title === 'Revised Alpha') await verifyFirstPaint('active reload', 'rich', marker(richTarget), reload, {sameDocument: true});
    else await reload();
    aligned(await at(richTarget), beforeMissing, 'Active frontmatter reload ' + title);
  }

  const beforeWidth = await readAt(richTarget);
  await openB();
  await run('style', 'reading-width', '.crepe-host .milkdown .ProseMirror { max-width: 20rem !important }');
  await openA();
  const narrow = await at(richTarget);
  assert.ok(narrow.width < beforeWidth.width && narrow.height > beforeWidth.height, 'Narrow column must reflow the fixture');
  aligned(narrow, beforeWidth, 'Narrow column');

  // Force a late geometry change above the restored text after first paint.
  // Disable native scroll anchoring here to exercise Iris's correction.
  await run('style', 'reading-native', '.crepe-host { overflow-anchor: none }');
  await openB(); await openA();
  await run('style', 'reading-delayed', '.crepe-host .ProseMirror > p:first-of-type { padding-top: 180px }');
  await run('settle', 8);
  const afterGrowth = await at(richTarget);
  assert.ok(afterGrowth.height >= narrow.height + 150, 'Delayed block did not grow');
  aligned(afterGrowth, beforeWidth, 'Delayed layout');
  const chosen = await readAt(35);
  await run('style', 'reading-delayed', '.crepe-host .ProseMirror > p:first-of-type { padding-top: 260px }');
  await pause(1150);
  const afterInput = await at(35);
  assert.ok(afterInput.offset !== null && Math.abs(afterInput.offset - chosen.offset) < 120,
    'Restoration pulled the user back after wheel input: ' + JSON.stringify(afterInput));
  await run('style', 'reading-width', '');
  await run('style', 'reading-delayed', '');
  await run('settle');

  const bottom = await run('bottom');
  await openB(); await openA();
  const sameEnd = await run('point', bottom.label);
  assert.ok(Math.abs(sameEnd.top + sameEnd.limit - sameEnd.height) < 2, 'Unchanged end must remain pinned');
  await openB(); rewrite([...prefixed, ...Array.from({length: 45}, (_, i) => 'New trailing text ' + i)]); await openA();
  const afterAppend = await run('point', bottom.label);
  aligned(afterAppend, bottom, 'Appending content keeps the last read line');
  assert.ok(afterAppend.height - afterAppend.limit - afterAppend.top > 500, 'Appended material is below the reader');
  await readAt(richTarget);
  await openB(); rewrite([...prefixed, ...prefixed]); await openA();
  assert.ok((await at(1)).top <= 1, 'Ambiguous quote must fall back to the top');
  await openB(); rewrite(blocks); await openA();
  await readAt(richTarget);
  await openB(); rewrite(blocks.filter(line => !line.startsWith(marker(richTarget)))); await openA();
  assert.ok((await at(1)).top <= 1, 'Deleted quote must fall back to the top');

  // Serve deterministic image bytes from this test process. The second URL
  // forces a fresh decode and holds the response until the target is on screen.
  const protocol = contents.session.protocol;
  let release;
  const releaseImage = new Promise(resolve => { release = resolve; });
  protocol.handle('https', async request => {
    const url = new URL(request.url);
    if (url.hostname !== 'reading-position.invalid') return new Response(null, {status: 404});
    const height = url.pathname === '/large.svg' ? 260 : 20;
    if (height === 260) await releaseImage;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="' + height +
      '"><rect width="80" height="' + height + '" fill="green"/></svg>';
    return new Response(svg, {headers: {'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store'}});
  });
  function withMedia(size) {
    const body = [...blocks];
    body.splice(72, 0, 'Illustration ![image](https://reading-position.invalid/' + size + '.svg) beside text.');
    body.splice(81, 0, ['```mermaid', 'flowchart LR', 'Source-->Result', '```'].join('\n'));
    return body;
  }
  try {
    await openB(); rewrite(withMedia('small')); await openA();
    await readAt(richTarget);
    await run('waitForMedia', 20);
    const beforeMedia = await readAt(richTarget);
    await openB(); rewrite(withMedia('large')); await openA();
    aligned(await at(richTarget), beforeMedia, 'Before delayed image resolves');
    release();
    await run('waitForMedia', 260);
    const afterMedia = await at(richTarget);
    assert.ok(afterMedia.height > beforeMedia.height + 100, 'Decoded image must change actual page height');
    aligned(afterMedia, beforeMedia, 'Image decode with Mermaid');
  } finally {
    release();
    protocol.unhandle('https');
  }
  const codeBody = [...blocks];
  const codeLines = Array.from({length: 220}, (_, i) => 'const example' + i + ' = ' + i + ';');
  codeBody.splice(richTarget, 0, ['```javascript', ...codeLines, '```'].join('\n'));
  codeBody.splice(codeBody.indexOf('## Review target') + 1, 0, '```mermaid\nflowchart TD\nA-->B\nB-->C\n```');
  codeBody.splice(1, 0, '```\nFirst plain text fence.\n```');
  await openB(); rewrite(codeBody); await openA();
  await readAt(richTarget);
  await openB();
  await verifyFirstPaint('paragraph above code fence', 'rich', marker(richTarget), openA, {highlightedCode: true});
  const codeLine = codeLines[135];
  const inCode = await run('seek', codeLine);
  await openB();
  await verifyFirstPaint('inside a multi-line code fence', 'rich', codeLine, openA, {highlightedCode: true});
  const restoredCode = await run('point', codeLine);
  checkOrdinaryVisit(restoredCode, inCode, 'Code line after reopen');
  assert.ok(Math.abs(restoredCode.offset - inCode.offset) <= 2, 'Restored code line moved');
  assert.ok(await contents.executeJavaScript(`!!document.querySelector(
    '[data-doc-frame="presented"] .milkdown-code-block-placeholder')`), 'Offscreen fences should remain lazy');
  const belowFence = await readAt(richTarget + 1);
  await openB();
  await verifyFirstPaint('paragraph below long code fence', 'rich', marker(richTarget + 1), openA);
  checkOrdinaryVisit(await at(richTarget + 1), belowFence, 'Below a long fence');
  // Enter through the last header control while the restored paragraph is
  // still being corrected. A native Tab moves the caret into the first line.
  await openB(); await openA();
  // The smoke window stays offscreen and never takes OS focus. Chromium
  // needs page focus to dispatch focusin during native keyboard navigation.
  contents.debugger.attach();
  await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {enabled: true});
  await contents.executeJavaScript(`(() => {
    const frame = document.querySelector('[data-doc-frame="presented"]');
    const body = frame.querySelector('.ProseMirror');
    if (!document.hasFocus()) throw new Error('Missing keyboard focus');
    const headerButtons = [...frame.querySelectorAll('button:not(:disabled)')].filter(button =>
      button.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING);
    headerButtons.at(-1).focus();
  })()`);
  contents.sendInputEvent({type: 'keyDown', keyCode: 'Tab'});
  contents.sendInputEvent({type: 'keyUp', keyCode: 'Tab'});
  await run('settle', 5);
  const keyboardLanding = await at(1);
  contents.debugger.detach();
  assert.ok(keyboardLanding.editorFocused && keyboardLanding.offset !== null && keyboardLanding.offset >= 0 &&
    keyboardLanding.offset < keyboardLanding.limit, 'Tab left the caret offscreen: ' + JSON.stringify(keyboardLanding));
  await openB(); await openA();
  checkOrdinaryVisit(await at(1), keyboardLanding, 'Reopen after Tab to the first line');
  await run('seek', codeLine);
  await verifyFirstPaint('leave a code fence during slow read', 'rich', 'Document B marker.',
    () => delayedOpen(pathB, openB), {richScope: ':has(a[href$="a.md#review-target"])'});
  await verifyFirstPaint('fragment beside Mermaid preview', 'rich', 'Review target', () => run('link', 'review-target'));
  await openB();
  await verifyFirstPaint('document start with plain text fence', 'rich', marker(1), () => run('link', 'absent'));
  await run('open', html, 'HTML sample', 'preview');
  await run('toggleMode', 'source');
  const htmlLine = '<p>' + marker(75);
  const htmlStart = await run('seek', htmlLine);
  await openB();
  await verifyFirstPaint('HTML source reopen', 'source', htmlLine, () => run('open', html, 'HTML sample', 'source'));
  aligned(await run('point', htmlLine), htmlStart, 'HTML source round trip');
  unchanged();
  const failedPaint = paintResults.filter(result => !result.ok);
  assert.ok(!failedPaint.length, 'First visible destination frames: ' + JSON.stringify(failedPaint));

  await run('open', draft, 'Draft', 'rich');
  const suffix = ' Input immediately before navigation.';
  // Use the actual editable surface. Yield only to mutation observers; the
  // editor's debounced publication cannot fire between this input and click.
  await contents.executeJavaScript('(' + (async (text, destination) => {
    const editor = document.querySelector('.crepe-host .ProseMirror');
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor.querySelector('p'));
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand('insertText', false, text)) throw new Error('Draft input failed');
    await Promise.resolve();
    document.querySelector('button[aria-label="' + CSS.escape(destination) + '"]').click();
  }).toString() + ')(' + JSON.stringify(suffix) + ',' + JSON.stringify(b) + ')');
  await run('waitForTitle', 'Beta');
  assert.ok(readFileSync(join(project, draft), 'utf8').includes('Draft paragraph.' + suffix),
    'Immediate navigation lost pending editor input');
  unchanged();
  return {richRoundTrips: 10, sourceRoundTrips: 10, uniqueInsert: 'both modes', ambiguous: 'top',
    deleted: 'top', fragment: 'explicit', missingFragment: 'top', columnReflow: true,
    lateLayout: true, delayedImageAndMermaid: true, userTakesOver: true, filesUnchanged: true,
    sourceSeparatorErrorPx: Math.abs(reopenedBlank.offset - belowBlank.offset),
    nativeScrollbar: true, keyboardLanding: keyboardLanding.first,
    activeFrontmatter: true, endAndAppend: true, htmlSource: true, pendingInputSaved: true,
    measuredFirstPaint: paintResults.map(result => ({case: result.name, painted: result.offsets.length,
      maxOffsetPx: Math.max(...result.offsets.map(Math.abs)), blank: result.blank,
      placeholders: result.placeholders, unhighlighted: result.unhighlighted}))};
};
