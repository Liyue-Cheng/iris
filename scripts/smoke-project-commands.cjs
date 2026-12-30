// Production Electron / isolated project. Run after building with
// node scripts/smoke-launch.mjs . --project-commands
const { mkdirSync, readFileSync, writeFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const dev = { description: '启动开发服务器', icon: 'play', command: 'npm run dev', terminal: 'iris' };

exports.prepare = profile => {
  const project = join(profile, 'project');
  const settings = join(project, '.iris', 'settings.json');
  for (const folder of ['status', 'issue', 'report', 'misc']) {
    mkdirSync(join(project, '.iris', 'default', folder), { recursive: true });
  }
  writeFileSync(settings, JSON.stringify({
    version: 1, layoutVersion: 2, agentContext: { entries: ['AGENTS.md'] },
    prompts: { project: '' }, toolbar: { actions: [dev] },
  }));
  writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { dev: 'node dev.cjs' } }));
  writeFileSync(join(project, 'dev.cjs'), `
    const fs = require('node:fs')
    fs.appendFileSync('started', process.pid + '\\n')
    setInterval(() => { if (fs.existsSync('finish')) process.exit(0) }, 100)
    setTimeout(() => process.exit(1), 30000)
  `);
  return { project, settings };
};

exports.verify = async (contents, { project, settings }) => {
  const evaluate = (fn, ...args) => contents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  const until = async (fn, label) => {
    for (let n = 0; n < 160; n++) {
      if (await fn()) return;
      await sleep(70);
    }
    throw new Error(label + ': ' + await evaluate(() => document.body.innerText.slice(-1100)));
  };
  const click = (...labels) => until(() => evaluate(choices => {
    const button = [...document.querySelectorAll('button')].find(b => !b.disabled &&
      (choices.includes(b.getAttribute('aria-label')) || choices.includes(b.textContent.trim())));
    if (!button) return false;
    button.click();
    return true;
  }, labels), labels.join('/'));
  const load = () => JSON.parse(readFileSync(settings, 'utf8'));
  const run = label => until(() => evaluate(name => {
    const item = [...document.querySelectorAll('button, [role="menuitem"]')].find(element =>
      element.getAttribute('aria-label') === name ||
      (element.getAttribute('role') === 'menuitem' && element.textContent.startsWith(name)));
    if (item && !item.disabled && item.getAttribute('aria-disabled') !== 'true') {
      item.click();
      return true;
    }
    const more = document.querySelector('[aria-label="More project commands"],[aria-label="更多项目命令"]');
    if (more?.getAttribute('aria-expanded') === 'false') {
      more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    return false;
  }, label), label);
  const config = load();
  const started = join(project, 'started');
  const runs = () => existsSync(started) ? readFileSync(started, 'utf8').trim().split('\n').map(Number) : [];
  const build = { description: '编译版本', icon: 'rocket', command: 'npm run build', terminal: 'iris' };
  const stop = () => writeFileSync(join(project, 'finish'), '');
  // The test project starts without managed entry files. Accept the normal
  // projection prompt only inside this isolated test profile.
  await click('写入修改', 'Apply changes', 'Write changes');
  const entry = join(project, 'AGENTS.md');
  await until(() => existsSync(entry) && readFileSync(entry, 'utf8').includes('toolbar.actions'), 'protocol projection');
  await sleep(400);
  Object.assign(config, load());
  const initialId = config.toolbar.actions[0].id;
  assert.match(initialId, /^[a-z0-9-]{1,64}$/);
  config.toolbar.actions.push(build);
  writeFileSync(settings, JSON.stringify(config));
  await until(() => evaluate(() => !!document.querySelector('[aria-label="编译版本"]')), 'external edit');
  const buildId = load().toolbar.actions[1].id;
  assert.match(buildId, /^[a-z0-9-]{1,64}$/);
  assert.notEqual(buildId, initialId);
  assert.deepEqual(runs(), []);
  await evaluate(() => document.querySelector('.lucide-cog').closest('button').click());
  await click('左栏快捷命令', 'Toolbar commands');
  if (process.env.IRIS_COMMAND_NARROW) {
    const win = require('electron').BrowserWindow.fromWebContents(contents);
    win.setMinimumSize(700, 480);
    win.setContentSize(810, 570);
  }
  await click('编辑命令', 'Edit command');
  await click('停止上一次并重新运行', 'Stop and restart');
  await until(() => load().toolbar.actions[0].onRepeat === 'restart', 'save restart');
  const { id } = load().toolbar.actions[0];
  assert.equal(id, initialId);
  assert.deepEqual(load().toolbar.actions[1], { ...build, id: buildId });
  await sleep(600);
  assert.ok(await evaluate(() => [...document.querySelectorAll('[role="radiogroup"]')]
    .every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right < innerWidth)));
  if (process.env.IRIS_COMMAND_SCREENSHOT) {
    const bounds = await evaluate(() => {
      const rect = document.querySelector('[role="dialog"] nav').closest('[role="dialog"]').getBoundingClientRect();
      return { x: Math.floor(rect.x) - 8, y: Math.floor(rect.y) - 8,
        width: Math.ceil(rect.width) + 16, height: Math.ceil(rect.height) + 16 };
    });
    const zoom = contents.getZoomFactor();
    const area = Object.fromEntries(Object.entries(bounds).map(([key, value]) => [key, Math.round(value * zoom)]));
    writeFileSync(process.env.IRIS_COMMAND_SCREENSHOT, (await contents.capturePage(area)).toPNG());
  }
  await click('系统终端', 'System terminal');
  await until(() => load().toolbar.actions[0].terminal === 'system', 'save system');
  assert.equal(load().toolbar.actions[0].onRepeat, undefined);
  await until(() => evaluate(() => document.querySelectorAll('[role="radiogroup"]').length === 1), 'hidden repeat policy');
  await click('Iris 终端', 'Iris terminal');
  await until(() => load().toolbar.actions[0].onRepeat === 'new', 'reset policy');
  await click('停止上一次并重新运行', 'Stop and restart');
  await until(() => load().toolbar.actions[0].onRepeat === 'restart', 'restore restart');
  assert.equal(load().toolbar.actions[0].id, id);
  await click('关闭（Esc）', 'Close (Esc)');
  await sleep(400);
  try {
    await run(dev.description);
    await click('仅运行一次', 'Run once');
    await until(() => runs().length === 1, 'first run');
    const reordered = load();
    reordered.toolbar.actions.reverse();
    const renamed = '重新启动服务';
    reordered.toolbar.actions[1].description = renamed;
    writeFileSync(settings, JSON.stringify(reordered));
    await run(renamed);
    // Not remembered, so the reordered and renamed button asks again and names the run it stops.
    await until(() => evaluate(() => /将先停止|Stops first/.test(document.body.innerText)),
      'confirmation names the old run');
    await click('取消', 'Cancel');
    await sleep(500);
    assert.equal(runs().length, 1);
    process.kill(runs()[0], 0);
    await run(renamed);
    await until(() => evaluate(() => {
      const box = document.querySelector('[role="dialog"] input[type="checkbox"]');
      if (!box) return false;
      box.click();
      return box.checked;
    }), 'tick remember');
    await click('记住并运行', 'Remember and run');
    await until(() => runs().length === 2, 'second run');
    const [first, next] = runs();
    assert.notEqual(first, next);
    assert.throws(() => process.kill(first, 0), { code: 'ESRCH' });
    // Remembered: the next restart asks nothing, and the machine store holds no command text.
    await until(() => evaluate(() => !document.querySelector('[role="dialog"]')), 'dialog closed');
    await run(renamed);
    await until(() => runs().length === 3, 'remembered run');
    assert.equal(await evaluate(() => !!document.querySelector('[role="dialog"]')), false);
    const stores = ['.iris', '.iris-dev'].map(name => join(project, '..', name, 'command-trust.json')).filter(existsSync);
    assert.equal(stores.length, 1);
    const stored = readFileSync(stores[0], 'utf8');
    assert.equal(stored.includes(dev.command), false);
    assert.equal(Object.keys(JSON.parse(stored).projects).length, 1);
    const last = runs()[2];
    stop();
    await until(() => {
      try { process.kill(last, 0); return false; } catch { return true; }
    }, 'test child exited');
    // Keep the machine list mounted in a second window. It should refresh
    // from the trust change even though neither window is editing settings.
    const { BrowserWindow } = require('electron');
    const opened = await evaluate(root => window.api.invoke('window:open-project', { root }), project);
    assert.equal(opened.opened, true);
    const peer = BrowserWindow.getAllWindows().find(win => win.webContents.id !== contents.id).webContents;
    const remote = fn => peer.executeJavaScript(`(${fn})()`);
    await until(() => remote(() => !!document.querySelector('[aria-label="编译版本"]')), 'second toolbar ready');
    await remote(() => document.querySelector('.lucide-cog').closest('button').click());
    await until(() => remote(() => {
      const tab = [...document.querySelectorAll('button')].find(button =>
        ['左栏快捷命令', 'Toolbar commands'].includes(button.textContent.trim()));
      if (!tab) return false;
      tab.click();
      return true;
    }), 'open second settings panel');
    await until(() => remote(() => /已记住 1 条|1 remembered/.test(document.body.innerText)),
      'remembered project in second window');
    // Let the watcher observe a complete file without the remembered command.
    // Restoring the same command must prompt again even with its original id.
    const restored = load();
    const removed = load();
    removed.toolbar.actions = removed.toolbar.actions.filter(action => action.id !== id);
    writeFileSync(settings, JSON.stringify(removed));
    await until(() => Object.keys(JSON.parse(readFileSync(stores[0], 'utf8')).projects).length === 0,
      'retired grant on disk');
    await until(() => remote(() => /没有项目记住过命令|No project has remembered commands/.test(document.body.innerText)),
      'second window shows empty trust list');
    const label = '恢复开发服务器';
    restored.toolbar.actions.find(action => action.id === id).description = label;
    writeFileSync(settings, JSON.stringify(restored));
    await run(label);
    await until(() => evaluate(() => !!document.querySelector('[role="dialog"] input[type="checkbox"]')),
      'restored command asks again');
    await click('取消', 'Cancel');
    assert.equal(runs().length, 3);
    return { refreshed: true, edited: true, cancelled: true, restarted: true, remembered: true, retired: true, synced: true };
  } finally { stop(); }
};
