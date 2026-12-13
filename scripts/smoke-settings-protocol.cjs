// Exercise the built app in a disposable Electron profile.
// node scripts/smoke-launch.mjs . --settings-protocol
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.prepare = profile => {
  const root = join(profile, 'project');
  const settings = join(root, '.iris', 'settings.json');
  const entry = join(root, 'AGENTS.md');
  const guide = join(root, '.iris', 'settings-protocol.md');
  const docops = join(root, '.iris', 'document-operations-protocol.md');
  mkdirSync(join(root, '.iris', 'default', 'issue'), { recursive: true });
  const json = JSON.stringify({
    version: 1, layoutVersion: 2, agentContext: { entries: ['AGENTS.md', 'CLAUDE.md'] },
    prompts: { project: '' }, toolbar: { actions: [] }, future: { keep: 42 },
  });
  writeFileSync(settings, json);
  writeFileSync(entry, '# My project\n');
  return { root, settings, entry, guide, docops, json };
};

exports.verify = async (contents, { root, settings, entry, guide, docops, json }) => {
  const evaluate = (fn, ...args) => contents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  const until = async (fn, label) => {
    for (let n = 0; n < 110; n++) {
      if (await fn()) return;
      await sleep(80);
    }
    throw new Error(label + ': ' + await evaluate(() => document.body.innerText.slice(-1300)));
  };
  const click = (...labels) => until(() => evaluate(choices => {
    const dialog = [...document.querySelectorAll('[role="dialog"][data-state="open"]')].at(-1) ?? document;
    const button = [...dialog.querySelectorAll('button')].find(b => !b.disabled &&
      choices.some(label => b.textContent.trim().startsWith(label)));
    if (!button) return false;
    button.click();
    return true;
  }, labels), labels.join('/'));
  const capture = async name => {
    if (!process.env.IRIS_PROTOCOL_SCREENSHOTS) return;
    await sleep(350);
    const rect = await evaluate(() => {
      const r = document.querySelector('[role="dialog"] nav').closest('[role="dialog"]').getBoundingClientRect();
      return { x: r.x - 6, y: r.y - 6, width: r.width + 12, height: r.height + 12 };
    });
    const zoom = contents.getZoomFactor();
    const area = Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, Math.round(value * zoom)]));
    const image = await contents.capturePage(area);
    writeFileSync(join(process.env.IRIS_PROTOCOL_SCREENSHOTS, name + '.png'), image.toPNG());
  };
  const read = path => readFileSync(path, 'utf8');
  const original = read(guide);
  assert.match(original, /"onRepeat": "restart"/);
  const docopsOriginal = read(docops);
  assert.match(docopsOriginal, /^<!-- iris-document-operations-protocol version="1" sha="[a-f0-9]{12}" -->/);
  assert.equal(read(settings), json);
  assert.equal(read(entry), '# My project\n');
  await click('写入修改', 'Apply changes', 'Write changes');
  const vendor = join(root, 'CLAUDE.md');
  await until(() => existsSync(vendor) && read(vendor).includes('settings-protocol.md'), 'entry sync');
  await sleep(450);
  const before = [entry, vendor, settings].map(read);
  assert.match(read(entry), /^# My project/);
  for (const path of [entry, vendor]) {
    assert.match(read(path), /settings-protocol\.md/);
    assert.match(read(path), /document-operations-protocol\.md/);
    assert.doesNotMatch(read(path), /onRepeat/);
  }
  const win = require('electron').BrowserWindow.fromWebContents(contents);
  if (process.env.IRIS_PROTOCOL_NARROW) {
    win.setMinimumSize(700, 480);
    win.setContentSize(830, 610);
  } else {
    win.setContentSize(1240, 950);
  }
  await evaluate(() => document.querySelector('.lucide-cog').closest('button').click());
  await click('协议管理', 'Protocols');
  await until(() => evaluate(() => document.body.innerText.includes('settings-protocol.md')
    && document.body.innerText.includes('document-operations-protocol.md')), 'guide rows');
  await capture('protocols');
  await evaluate(() => {
    const area = document.querySelector('[role="dialog"] textarea');
    const draft = document.documentElement.lang?.startsWith('zh') || document.body.innerText.includes('协议管理')
      ? '修改代码后运行相关测试，并说明未覆盖的场景。'
      : 'Run the relevant tests and describe any gaps in coverage.';
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, draft);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const modified = original.replace('# Iris project settings', '# My local settings notes');
  writeFileSync(guide, modified);
  await click('查看恢复差异', 'Review changes');
  const diff = await evaluate(() => {
    const pre = document.querySelector('[role="dialog"] pre');
    pre.scrollIntoView({ block: 'center' });
    return pre.textContent;
  });
  assert.match(diff, /- # My local settings notes/);
  assert.match(diff, /\+ # Iris project settings/);
  await capture('difference');
  const restore = () => click('恢复标准文件', 'Restore standard file');
  await restore();
  await click('取消', 'Cancel');
  await sleep(400);
  assert.equal(read(guide), modified);
  await restore();
  await until(() => evaluate(() => document.querySelectorAll('[role="dialog"][data-state="open"]').length === 2), 'confirm');
  await restore();
  await until(() => read(guide) === original, 'restored');
  await sleep(450);
  assert.match(await evaluate(() => document.querySelector('[role="dialog"] textarea').value), /修改代码|Run the relevant tests/);
  assert.ok(await evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].some(
    b => !b.disabled && /保存并同步|Save and Sync/.test(b.textContent))));
  assert.deepEqual([entry, vendor, settings].map(read), before);
  assert.equal(read(docops), docopsOriginal);
  assert.ok(await evaluate(() => [...document.querySelectorAll('[role="dialog"] section')]
    .every(el => el.scrollWidth <= el.clientWidth + 1)));
  return { autoCreated: true, confirmedEntries: true, diff: true, cancelled: true, restored: true, draftPreserved: true };
};
