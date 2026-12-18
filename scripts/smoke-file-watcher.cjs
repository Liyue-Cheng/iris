// Production renderer + real disk writes, with a deliberate IPC notification gap.
// Run: npm run build && node scripts/smoke-launch.mjs . --file-watcher
const { mkdirSync, writeFileSync, renameSync, rmSync, statSync, utimesSync } = require('node:fs');
const { dirname, join } = require('node:path');
const assert = require('node:assert/strict');

const docPath = '.iris/default/misc/Markdown 监听测试.md';
const assetsPath = docPath.replace(/\.md$/, '.assets');
const content = marker => '---\ntitle: Watcher regression\nstatus: Active\n---\n\n' + marker + '\n';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.prepare = profile => {
  const project = join(profile, 'project');
  mkdirSync(dirname(join(project, docPath)), { recursive: true });
  writeFileSync(join(project, docPath), content('Initial content'));
  return { project };
};

exports.verify = async (contents, { project }) => {
  const evaluate = (fn, ...args) => contents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  const stages = [];
  const until = async (read, label, timeout = 9000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await read()) { stages.push({ label, ms: Date.now() - start }); return; }
      await pause(50);
    }
    throw new Error('Timed out: ' + label + '\n' + await evaluate(() => document.body.innerText.slice(-3000)));
  };
  const bodyIs = marker => evaluate(text => [...document.querySelectorAll('.doc-view .ProseMirror')]
    .some(el => el.textContent.includes(text)), marker);
  const countIs = count => evaluate(n => {
    const button = document.querySelector('.doc-view .lucide-paperclip')?.closest('button');
    return button && Number(button.textContent.trim() || 0) === n;
  }, count);
  const put = (path, text) => {
    const abs = join(project, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  };
  assert.equal(await evaluate(() => document.visibilityState), 'visible', 'periodic reconciliation requires a visible document');
  await evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await until(() => evaluate(path => Boolean(document.querySelector('button[aria-label="' + CSS.escape(path) + '"]')), docPath), 'sidebar ready');
  await evaluate(path => document.querySelector('button[aria-label="' + CSS.escape(path) + '"]').click(), docPath);
  await until(() => bodyIs('Initial content'), 'initial document');
  await until(() => countIs(0), 'initial empty assets');

  put(docPath, content('External write observed'));
  await until(() => bodyIs('External write observed'), 'external document write');
  put(docPath + '.tmp', content('Atomic replacement observed'));
  renameSync(join(project, docPath + '.tmp'), join(project, docPath));
  await until(() => bodyIs('Atomic replacement observed'), 'atomic document replacement');

  put(assetsPath + '/first.txt', 'asset');
  await until(() => countIs(1), 'asset directory creation updates badge');
  await evaluate(() => document.querySelector('.doc-view .lucide-paperclip').closest('button').click());
  await until(() => evaluate(() => document.querySelector('[role="dialog"]')?.textContent.includes('first.txt')), 'asset panel first entry');
  put(assetsPath + '/second.txt', 'asset');
  await until(() => evaluate(() => document.querySelector('[role="dialog"]')?.textContent.includes('second.txt')), 'open asset panel refresh');
  await until(() => countIs(2), 'second asset updates badge');
  put('dist/release/preview.html', '<p>preview</p>');
  put(assetsPath + '/artifacts.txt', '# Deliverables\ndist/release\n');
  await until(() => countIs(1), 'badge prioritizes the new artifact');
  await until(() => evaluate(() => document.querySelector('[data-tab="resources"][aria-selected="true"]') &&
    document.querySelector('[data-tab="artifacts"] .asset-count')?.textContent === '1'), 'external edit keeps active tab');
  await evaluate(() => document.querySelector('[data-tab="artifacts"]').click());
  await until(() => evaluate(() => Boolean(document.querySelector('[role="dialog"] [aria-label="dist/release"]'))), 'external association updates panel');
  await evaluate(() => document.querySelector('[role="dialog"] [aria-label="dist/release"]').click());
  await until(() => evaluate(() => document.querySelector('[role="dialog"]')?.textContent.includes('preview.html')), 'artifact folder expands');
  await until(() => countIs(1), 'expanding leaves the top-level count unchanged');
  put('dist/release/extra.txt', 'new child without a manifest edit');
  await until(() => evaluate(() => document.querySelector('[role="dialog"]')?.textContent.includes('extra.txt')),
    'reconciliation refreshes the open folder without a manifest change');
  // This directory is created above, strictly below the isolated fixture project.
  rmSync(join(project, assetsPath), { recursive: true, force: true });
  await until(() => countIs(0), 'asset directory removal clears badge');
  await until(() => evaluate(() => {
    const panel = document.querySelector('[role="dialog"]');
    return panel && !panel.querySelector('.asset-breadcrumbs, .asset-row');
  }), 'asset directory removal clears panel');
  await evaluate(() => document.querySelector('[data-tab="resources"]').click());

  // Drop only the filesystem push channel; reads and every other IPC stay real.
  // A visible, non-activating smoke window exercises the ordinary periodic path.
  const send = contents.send;
  let dropped = 0;
  contents.send = function(channel, ...args) {
    if (channel === 'evt:fs:iris-changed') { dropped++; return; }
    return send.call(this, channel, ...args);
  };
  try {
    // Exercise the open panel independently: replacing the document below may
    // remount its header and close the panel as part of the editor refresh.
    put(assetsPath + '/recovered.txt', 'asset after a missed event');
    await until(() => countIs(1), 'periodic badge recovery without notifications');
    await until(() => evaluate(() => document.querySelector('[role="dialog"]')?.textContent.includes('recovered.txt')), 'periodic panel recovery without notifications');

    const file = join(project, docPath);
    const before = statSync(file);
    put(docPath, content('Missed notification caught!'));
    utimesSync(file, before.atimeMs / 1000, before.mtimeMs / 1000);
    const after = statSync(file);
    assert.equal(after.size, before.size, 'missed event fixture preserves document size');
    assert.ok(Math.abs(after.mtimeMs - before.mtimeMs) < 1, 'missed event fixture restores modification time');
    await until(() => bodyIs('Missed notification caught!'), 'periodic document recovery without notifications');
    await until(() => countIs(1), 'asset badge survives document recovery');
    assert.ok(dropped > 0, 'the notification fault was exercised');
  } finally { contents.send = send; }
  return { stages, dropped, reopenedDocument: false };
};
