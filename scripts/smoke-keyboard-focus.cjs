// After building: node scripts/smoke-launch.mjs . --keyboard-focus
// Exercise the real Radix close animation, xterm and PTY in an isolated project.
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync, readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

exports.prepare = profile => {
  const project = join(profile, 'project');
  const workspace = join(project, '.iris', 'default');
  for (const type of ['issue', 'report', 'status', 'misc']) {
    mkdirSync(join(workspace, type), { recursive: true });
  }
  writeFileSync(join(project, '.iris', 'settings.json'), JSON.stringify({
    version: 1, layoutVersion: 2, agentContext: { entries: ['AGENTS.md'] }, prompts: { project: '' },
  }));
  writeFileSync(join(workspace, 'issue', 'focus.md'), '---\ntitle: Focus\nstatus: In Progress\n---\n\nTest.\n');
  // A distinct file per PTY proves the first key reached the chosen process.
  writeFileSync(join(project, 'input.cjs'), `
    const fs = require('node:fs');
    const file = 'keys-' + process.pid;
    process.stdin.setRawMode(true);
    process.stdin.on('data', data => fs.appendFileSync(file, data));
    fs.writeFileSync(file, '');
    setTimeout(() => process.exit(0), 45000);
  `);
  return { project };
};

exports.verify = async (contents, { project }) => {
  const evaluate = (fn, ...args) => contents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  const send = (method, params) => contents.debugger.sendCommand(method, params);
  const until = async (check, label) => {
    for (let i = 0; i < 160; i++) {
      if (await check()) return;
      await wait(50);
    }
    const target = await evaluate(() => [document.activeElement.tagName, document.activeElement.ariaLabel,
      document.querySelector('[role="menu"]')?.dataset.state]);
    throw new Error('Timed out waiting for ' + label + ' (focus/menu ' + JSON.stringify(target) + ')');
  };
  const click = async (selector, index = 0) => {
    await until(() => evaluate((s, i) => !!document.querySelectorAll(s)[i], selector, index), selector);
    const point = await evaluate((s, i) => {
      const rect = document.querySelectorAll(s)[i].getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }, selector, index);
    await send('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved' });
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { ...point, type, button: 'left', clickCount: 1 });
    }
  };
  const press = async (key, code, windowsVirtualKeyCode, text) => {
    const info = { key, code, windowsVirtualKeyCode };
    await send('Input.dispatchKeyEvent', { ...info, type: text ? 'keyDown' : 'rawKeyDown', text });
    await send('Input.dispatchKeyEvent', { ...info, type: 'keyUp' });
  };
  const menu = '[role="menu"][data-state="open"]';
  const launcher = 'button[aria-label="New session"]';
  const banner = 'button[aria-label^="Switch sessions"]';
  const files = () => readdirSync(project).filter(name => name.startsWith('keys-'));
  const active = (selector, index = 0) => evaluate((s, i) =>
    document.activeElement === document.querySelectorAll(s)[i], selector, index);
  const openMenu = async (trigger, index = 0) => {
    await click(trigger, index);
    // The portal mounts before Radix registers the dismissable layer and
    // before the animated menu items reach their final hit rectangles.
    await until(() => evaluate(s => {
      const el = document.querySelector(s + ':focus-within');
      return !!el && !el.getAnimations().some(animation => animation.playState === 'running');
    }, menu), 'interactive menu');
  };
  const cancel = async trigger => {
    await openMenu(trigger);
    await press('Escape', 'Escape', 27);
    await until(() => active(trigger), 'Escape restoring ' + trigger);
    assert.equal(await evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid');
  };
  const select = async (trigger, index = 0) => {
    await openMenu(trigger, index);
    await click(menu + ' [role="menuitem"]');
    await until(() => active('.xterm-helper-textarea'), 'terminal focus');
    await until(() => evaluate(() => !document.querySelector('[role="menu"]')), 'menu unmount');
    // Radix posts onCloseAutoFocus after unmount.
    await wait(80);
    assert.ok(await active('.xterm-helper-textarea'), 'trigger stole focus after menu close');
  };
  contents.debugger.attach('1.3');
  try {
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await evaluate(() => [...document.querySelectorAll('[role="dialog"] button')]
      .find(b => /Apply changes|Write changes/.test(b.textContent))?.click());
    await until(() => evaluate(() => !document.querySelector('[role="dialog"]')), 'initial dialog');
    await cancel(launcher);
    await select(launcher);
    await until(() => files().length === 1, 'first PTY');
    const first = files()[0];
    await select(launcher, 1);
    await until(() => files().length === 2, 'second PTY');
    const second = files().find(file => file !== first);
    await select(banner);
    await press('a', 'KeyA', 65, 'a');
    await until(() => readFileSync(join(project, first), 'utf8') === 'a', 'first key in selected PTY');
    assert.equal(readFileSync(join(project, second), 'utf8'), '');
    await cancel(banner);
    await press('Tab', 'Tab', 9);
    await until(() => active(launcher, 1), 'Tab to the adjacent launcher');
    await click('button[aria-label$="/focus.md"]');
    await press('a', 'KeyA', 65, 'a');
    assert.deepEqual(await evaluate(() => {
      const row = document.activeElement;
      return [getComputedStyle(row).outlineStyle, getComputedStyle(row.querySelector('.iris-status-badge')).outlineStyle];
    }), ['solid', 'none']);
    return { launchers: 2, switched: true, firstKey: 'a', singleRowOutline: true };
  } finally {
    contents.debugger.detach();
    await evaluate(async () => {
      const { activeScope: expectedScope } = await window.api.invoke('window:bootstrap');
      const { sessions } = await window.api.invoke('session:list', { expectedScope });
      for (const { id: sessionId } of sessions.reverse()) await window.api.invoke('session:close', { expectedScope, sessionId });
    });
  }
};
