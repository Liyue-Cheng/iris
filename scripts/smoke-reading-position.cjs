// npm run smoke:reading exercises the built application with a real filesystem
// watcher, sidebar, Markdown editor and CodeMirror. Test input and measurement
// use the public DOM. No editor stores, framework internals or save APIs.
const { mkdirSync, readFileSync, writeFileSync, statSync } = require('node:fs');
const { dirname, join } = require('node:path');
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
  const rich = () => document.querySelector('.crepe-host .ProseMirror');
  const source = () => document.querySelector('.cm-host .cm-scroller');
  const scroller = () => source() || document.querySelector('.crepe-host');
  const lines = () => [...document.querySelectorAll(source()
    ? '.cm-host .cm-line' : '.crepe-host .ProseMirror :is(p,h2)')];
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
    await until(() => [...document.querySelectorAll('.doc-view input')].some(el => el.value === title), title);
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
  async function seek(label) {
    claim();
    const scroll = scroller();
    if (source() && !find(label)) {
      // CodeMirror virtualizes offscreen lines. Find the target using only
      // scrolling and the currently rendered rows.
      scroll.scrollTop = 0;
      await settle(2);
      while (!find(label) && scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1) {
        scroll.scrollTop += Math.floor(scroll.clientHeight * 0.75);
        await settle(2);
      }
    }
    const el = find(label);
    if (!el) throw new Error('Missing reading sample ' + label);
    scroll.scrollTop += bounds(el).top - scroll.getBoundingClientRect().top + 3;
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
  window.readingSmoke = { open, toggleMode, seek, point, link, style, settle, bottom, waitForTitle, waitForMedia };
}

exports.verify = async (contents, {project}) => {
  await contents.executeJavaScript('(' + installProbe.toString() + ')()');
  const run = (method, ...args) => contents.executeJavaScript(
    'window.readingSmoke[' + JSON.stringify(method) + '](...' + JSON.stringify(args) + ')');
  const openA = (mode = 'rich') => run('open', a, 'Alpha', mode);
  const openB = () => run('open', b, 'Beta', 'rich');
  const at = (n) => run('point', marker(n));
  const readAt = (n) => run('seek', marker(n));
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
  for (let i = 1; i <= 10; i++) {
    await openB(); await openA();
    checkOrdinaryVisit(await at(richTarget), richStart, 'Rich round trip ' + i);
  }
  await run('toggleMode', 'source');
  assert.ok((await at(1)).top <= 1, 'First source visit starts at top');
  const sourceStart = await readAt(sourceTarget);
  assert.ok(sourceStart.top > 500 && Math.abs(sourceStart.offset) < 8, 'Source starting point');
  for (let i = 1; i <= 10; i++) {
    await openB(); await openA('source');
    const restored = await at(sourceTarget);
    checkOrdinaryVisit(restored, sourceStart, 'Source round trip ' + i);
    assert.ok(!restored.activeSourceLine?.startsWith(marker(sourceTarget)), 'Restoration moved the source caret');
  }
  unchanged();
  await openB();
  const prefixed = [...Array.from({length: 20}, (_, i) => 'Inserted paragraph ' + i + '.'), ...blocks];
  rewrite(prefixed);
  await openA('source');
  aligned(await at(sourceTarget), sourceStart, 'External insert / source');
  await run('toggleMode', 'rich');
  aligned(await at(richTarget), richStart, 'External insert / rich');
  await openB();
  await run('link', 'review-target');
  const fragment = await run('point', 'Review target');
  assert.ok(fragment.offset !== null && fragment.offset >= -5 && fragment.offset < fragment.limit / 2,
    'Explicit link landed away from heading: ' + JSON.stringify(fragment));
  await openB();
  await run('link', 'absent');
  assert.ok((await at(1)).top <= 1, 'Unknown fragment opens a new document at its start');
  const beforeMissing = await readAt(richTarget);
  await run('link', 'absent');
  aligned(await at(richTarget), beforeMissing, 'Unknown fragment inside the current document');

  // Wait for the changed header to reach React before checking the body. A
  // stale renderer that had not received its watcher event would otherwise pass.
  for (const title of ['Revised Alpha', 'Alpha']) {
    writeExpected(expected.replace(/^title: .+$/m, 'title: ' + title));
    await run('waitForTitle', title);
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
  await run('open', html, 'HTML sample', 'preview');
  await run('toggleMode', 'source');
  const htmlLine = '<p>' + marker(75);
  const htmlStart = await run('seek', htmlLine);
  await openB();
  await run('open', html, 'HTML sample', 'source');
  aligned(await run('point', htmlLine), htmlStart, 'HTML source round trip');
  unchanged();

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
    activeFrontmatter: true, endAndAppend: true, htmlSource: true, pendingInputSaved: true};
};
