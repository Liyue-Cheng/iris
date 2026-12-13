/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { focusTerminalAfter, preserveTerminalFocus, registerTerminalFocus } from './terminal-focus';

const scope = { root: '/demo', generation: 1 };
const focus = vi.fn();
let unmount: () => void;

beforeEach(() => {
  projectScopeState.set(scope);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  focus.mockClear();
  unmount = registerTerminalFocus({ scope, id: 'a', focus });
});

afterEach(() => {
  unmount();
  projectScopeState.set(null);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('explicit terminal focus', () => {
  it('handles both mount orders and never replays a consumed request', async () => {
    expect(focus).not.toHaveBeenCalled();
    await focusTerminalAfter(async () => 'a');
    expect(focus).toHaveBeenCalledTimes(1);
    await focusTerminalAfter(async () => 'b');
    unmount();
    unmount = registerTerminalFocus({ scope: { ...scope, generation: 2 }, id: 'b', focus });
    expect(focus).toHaveBeenCalledTimes(1);
    unmount();
    unmount = registerTerminalFocus({ scope, id: 'b', focus });
    expect(focus).toHaveBeenCalledTimes(2);
    unmount();
    unmount = registerTerminalFocus({ scope, id: 'b', focus });
    expect(focus).toHaveBeenCalledTimes(2);
  });

  it('ignores failed or refused navigation and late results of an older launch', async () => {
    await focusTerminalAfter(async () => undefined);
    await expect(focusTerminalAfter(async () => { throw new Error('refused'); })).rejects.toThrow('refused');
    let complete!: (id: string) => void;
    const older = focusTerminalAfter(() => new Promise(resolve => { complete = resolve; }));
    await focusTerminalAfter(async () => 'b');
    complete('a');
    await older;
    expect(focus).not.toHaveBeenCalled();
    unmount();
    unmount = registerTerminalFocus({ scope, id: 'b', focus });
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it.each(['pointerdown', 'Tab', 'Escape', 'blur', 'focus', 'project'])(
    'yields to %s while awaiting the terminal', async (change) => {
      unmount();
      await focusTerminalAfter(async () => 'a');
      if (change === 'project') projectScopeState.set({ ...scope, generation: 2 });
      else if (change === 'blur') window.dispatchEvent(new Event('blur'));
      else if (change === 'focus') document.body.appendChild(document.createElement('input')).focus();
      else if (change === 'pointerdown') document.dispatchEvent(new Event('pointerdown'));
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: change }));
      unmount = registerTerminalFocus({ scope, id: 'a', focus });
      expect(focus).not.toHaveBeenCalled();
    },
  );

  it('tolerates the menu returning to its trigger and protects xterm on late menu close', async () => {
    document.body.innerHTML = '<button id="trigger"></button><div role="menu" aria-labelledby="submenu">' +
      '<button id="item"></button></div><div class="xterm"><textarea></textarea></div>';
    document.getElementById('item')!.focus();
    await focusTerminalAfter(async () => {
      preserveTerminalFocus(new Event('close', { cancelable: true }));
      document.getElementById('trigger')!.focus();
      return 'a';
    });
    expect(focus).toHaveBeenCalledOnce();
    const close = new Event('close', { cancelable: true });
    preserveTerminalFocus(close);
    expect(close.defaultPrevented).toBe(false);
    document.querySelector('textarea')!.focus();
    preserveTerminalFocus(close);
    expect(close.defaultPrevented).toBe(true);
  });

  it('respects focus changes after the menu has finished restoring focus', async () => {
    await focusTerminalAfter(async () => {
      preserveTerminalFocus(new Event('close'));
      document.body.appendChild(document.createElement('button')).focus();
      await Promise.resolve();
      document.body.appendChild(document.createElement('input')).focus();
      return 'a';
    });
    expect(focus).not.toHaveBeenCalled();
  });
});
