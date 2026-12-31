// Production renderer + disk fixture. Run node scripts/smoke-launch.mjs . --artifacts after npm run build.
const { readFileSync, writeFileSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, join } = require('node:path');
const assert = require('node:assert/strict');
const doc = '.iris/default/issue/build.md';
const next = '.iris/peer/issue/build.md';
const report = '.iris/default/report/check.md';
const preview = '.iris/default/issue/build.assets/preview';
const index = '.iris/default/issue/build.assets/artifacts.txt';
const pinned = '.iris/default/quick-access.txt';

exports.prepare = profile => {
  const project = join(profile, 'project');
  function put(path, value) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), value);
  }
  put(doc, '---\ntitle: Build\nstatus: In Review\n---\n[report](../report/check.md)\n');
  put(preview + '/index.html', '<p>preview</p>');
  put(preview + '/cover.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="8"/></svg>');
  put(report, '---\ntitle: Check\nstatus: Active\n---\nOriginal report\n');
  put('.iris/peer/report/check.md', '---\ntitle: Other\nstatus: Active\n---\nDifferent report\n');
  put('dist/release/app.txt', 'deliverable');
  put(index, '# Review\ndist/release\n' + report + '\n');
  put('legacy-only.txt', 'retired pin');
  put('.iris/default/external.txt', '../../legacy-only.txt\n');
  put(pinned, '# Shortcuts\ndist/release\n' + doc + '\n');
  return { project };
};

exports.verify = async (contents, { project }) => {
  // Stop at Electron's OS boundary. Never start an external app during a smoke run.
  const { BrowserWindow, shell } = require('electron');
  const openedPaths = [];
  shell.openPath = async target => { openedPaths.push(target); return ''; };
  const evaluate = (fn, ...args) => contents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const stages = [];
  const until = async (label, check) => {
    const start = Date.now();
    while (Date.now() - start < 7000) {
      if (await check()) { stages.push(label); return; }
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    throw new Error(label + ': ' + await evaluate(() => document.body.innerText.slice(-1800)));
  };
  const read = path => readFileSync(join(project, path), 'utf8');
  const button = path => 'button[aria-label="' + path + '"]';
  const click = selector => evaluate(css => document.querySelector(css).closest('button').click(), selector);
  const visible = selector => evaluate(css => !!document.querySelector(css), selector);
  const clip = '.doc-view .lucide-paperclip';
  const panel = '[role="dialog"] ';
  const openButton = path => panel + button(path) + ' ~ button[data-action="open-default"]';
  const openWithDefault = async (selector, path) => {
    const count = openedPaths.length;
    await (typeof selector === 'function' ? selector() : click(selector));
    await until('default app receives ' + path, async () =>
      openedPaths.length > count && !(await visible('.asset-panel button.asset-target:disabled')));
    assert.deepEqual(openedPaths.slice(count), [join(project, path)]);
  };
  const itemAction = async (path, name) => {
    await evaluate(selector => document.querySelector(selector).parentElement.querySelector('.asset-more')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), panel + button(path));
    const selector = '[role=menuitem][data-action="' + name + '"]';
    await until(name + ' is available', () => visible(selector));
    await evaluate(css => document.querySelector(css).click(), selector);
  };
  await evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await until('initial dialog closed', async () => !(await visible('[role=dialog]')));
  await until('uppercase Quick Access heading', () => evaluate(() =>
    document.querySelector('[role="region"][aria-label="QUICK ACCESS"]')?.textContent.includes('QUICK ACCESS')));
  await evaluate(() => {
    const region = document.querySelector('[role="region"][aria-label="QUICK ACCESS"]');
    if (region.textContent.includes('legacy-only.txt')) throw new Error('Retired manifest was loaded');
    [...region.querySelectorAll('button')].find(b => b.textContent.trim() === 'release').click();
  });
  await until('Quick Access expands the new project-relative pin', () => evaluate(() =>
    document.querySelector('[role="region"][aria-label="QUICK ACCESS"]')?.textContent.includes('app.txt')));
  await click(button(doc));
  await until('selected issue', () => visible(clip));
  await click(clip);
  await until('opens on registered artifacts', () => visible(panel + button('dist/release')));
  await openWithDefault(openButton('dist/release'), 'dist/release');
  assert.equal(await visible(openButton(report)), false, 'Iris documents keep the default app in the menu');
  await openWithDefault(() => itemAction(report, 'open-default'), report);
  await click(panel + button('dist/release'));
  await until('project folder', () => visible(panel + button('app.txt')));
  await openWithDefault(panel + button('app.txt'), 'dist/release/app.txt');
  await click(panel + '[data-tab="resources"]');
  await until('managed folder', () => visible(panel + button(preview)));
  await openWithDefault(openButton(preview), preview);
  await click(panel + button(preview));
  await until('managed folder contents', () => visible(panel + button('index.html')));
  await openWithDefault(panel + button('index.html'), preview + '/index.html');
  await click(panel + '[data-action="layout"]');
  await until('grid view', () => visible('.asset-items[data-grid="true"]'));
  await openWithDefault(openButton('cover.svg'), preview + '/cover.svg');
  await click(panel + button('cover.svg'));
  await until('image preview decodes', () => evaluate(() =>
    document.querySelector('.asset-viewer img')?.naturalWidth === 24));
  assert.equal(openedPaths.length, 6);
  await openWithDefault('.asset-viewer [data-action="open-default"]', preview + '/cover.svg');
  await click('.asset-viewer > button.absolute');
  await until('preview returns to the directory', async () => !(await visible('.asset-viewer')));
  await click(panel + '[data-action="layout"]');
  const before = read(index);
  await itemAction('cover.svg', 'register');
  await until('nested registration is visible', () => visible(panel + '.asset-tag'));
  assert.equal(read(index), before + preview + '/cover.svg\n');
  await itemAction('cover.svg', 'remove');
  await until('nested registration removed', async () => read(index) === before && !(await visible('.asset-tag')));
  assert.ok(existsSync(join(project, preview, 'cover.svg')));
  await click('.asset-footer button');
  await until('undo restores nested registration', () => visible(panel + '.asset-tag'));
  assert.equal(read(index), before + preview + '/cover.svg\n');
  await itemAction('cover.svg', 'remove');
  await until('return to original manifest', async () => read(index) === before && !(await visible('.asset-tag')));
  await click(panel + '.asset-breadcrumbs button');
  await until('managed folder at top level', () => visible(panel + button(preview)));
  await itemAction(preview, 'register');
  await until('registration retained in resources', () => visible(panel + '.asset-tag'));
  assert.equal(read(index), '# Review\ndist/release\n' + report + '\n' + preview + '\n');
  await click(panel + '[data-tab="artifacts"]');
  await until('tab remembers its own folder', () => visible(panel + button('app.txt')));
  await click(panel + '.asset-breadcrumbs button');
  await until('registered folder in artifact list', () => visible(panel + button(preview)));
  await click(panel + button(report));
  await until('internal navigation', () => evaluate(() => document.querySelector('.doc-view')?.textContent.includes('Original report')));
  await click(button(doc));
  const peer = '[data-collection-entry-workspace=".iris/peer"][data-collection-entry-type="issue"]';
  if (!(await visible(peer))) await evaluate(() =>
    [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'peer').previousElementSibling.click());
  await until('target workspace', () => visible(peer));
  const drop = () => evaluate((selector, target) => {
    const source = document.querySelector(selector);
    const header = document.querySelector(target).parentElement;
    const dataTransfer = new DataTransfer();
    for (const [node, type] of [[source, 'dragstart'], [header, 'dragover'], [header, 'drop'], [source, 'dragend']]) {
      node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    }
  }, button(doc), peer);
  await drop();
  await until('preview includes inbound and outbound edits', () => evaluate(() =>
    document.querySelectorAll('[role=dialog] del').length >= 3));
  const decide = yes => evaluate(ok => {
    const dialog = document.querySelector('[role=dialog]');
    const buttons = [...dialog.querySelectorAll('button')].filter(b => !b.querySelector('svg'));
    buttons[ok ? 1 : 0].click();
  }, yes);
  await decide(false);
  await until('cancel leaves document in place', async () => !(await visible('[role=dialog]')) && existsSync(join(project, doc)));
  assert.equal(read(pinned), '# Shortcuts\ndist/release\n' + doc + '\n');
  const opened = await evaluate(root => window.api.invoke('window:open-project', { root }), project);
  assert.equal(opened.opened, true);
  const second = BrowserWindow.getAllWindows().find(win => win.webContents.id !== contents.id).webContents;
  const remote = (fn, ...args) => second.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  await until('second window attached', () => remote(selector => !!document.querySelector(selector), button(doc)));
  await remote(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await remote(selector => document.querySelector(selector).click(), button(doc));
  await until('second window selected issue', () => remote(selector => !!document.querySelector(selector), clip));
  await drop();
  await until('fresh preview', () => visible(panel + 'del'));
  await decide(true);
  await until('cross-workspace move', () => visible(button(next)));
  assert.equal(read(pinned), '# Shortcuts\ndist/release\n' + next + '\n');
  assert.ok(read(next).includes('../../default/report/check.md'));
  assert.ok(read(index.replace('/default/', '/peer/')).includes(preview.replace('/default/', '/peer/')));
  await until('selection follows the move', () => evaluate(() =>
    document.querySelector('.doc-view .lucide-paperclip')?.closest('button')?.textContent.trim() === '3'));
  await until('second window follows the move', () => remote(selector =>
    document.querySelector('.doc-view .lucide-paperclip')?.closest('button')?.textContent.trim() === '3' &&
      !!document.querySelector(selector), button(next)));
  await remote(selector => document.querySelector(selector).closest('button').click(), clip);
  await until('second window reads the relocated manifest', () => remote(selector =>
    !!document.querySelector(selector), panel + button(preview.replace('/default/', '/peer/'))));
  return { stages };
};
