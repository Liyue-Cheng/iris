// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { THEME_GROUPS } from '@shared/theme-catalog';
import type { ThemeId } from '@shared/types';
import { ThemePicker } from '@renderer/components/settings/ThemePicker';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/cpu', () => ({ pipeline: {} }));
vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));

const onChange = vi.fn();
const originalScroll = HTMLElement.prototype.scrollIntoView;
let host: HTMLDivElement;
let root: Root;
let trigger: HTMLButtonElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('api', { platform: 'win32' });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  onChange.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  HTMLElement.prototype.scrollIntoView = originalScroll;
  vi.unstubAllGlobals();
});

async function render(value: ThemeId): Promise<void> {
  const picker = createElement(ThemePicker, { value, onChange, paneStyle: 'layered', titleBarStyle: 'system' });
  await act(async () => root.render(picker));
  trigger = host.querySelector('[role=combobox]')!;
}

async function key(key: string): Promise<void> {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function open(): Promise<void> {
  trigger.focus();
  await key('ArrowDown');
}

const preview = () => host.querySelector('div[data-theme]')?.getAttribute('data-theme');
const selected = () => document.querySelector('[role=option][aria-selected=true]')?.textContent;

it('shows the saved name when closed and every name next to its own swatch without hovering', async () => {
  await render('rose-pine-moon');
  expect(trigger.textContent).toBe('Rosé Pine Moon');
  await open();
  const groups = document.querySelectorAll('[role=listbox] [role=group]');
  expect(groups).toHaveLength(THEME_GROUPS.length);
  for (const [index, group] of groups.entries()) {
    const swatches = [...group.querySelectorAll('[role=option]')].map((item) =>
      item.querySelector('[data-theme]')?.getAttribute('data-theme'));
    expect(swatches).toEqual(THEME_GROUPS[index]!.themes);
  }
  expect([...document.querySelectorAll('[role=option]')].map((item) => item.textContent)).toEqual([
    'Paper', 'SaaS Light', 'Drenched Blossoms', 'Rosé Pine Dawn', 'Catppuccin Latte', 'Cutie',
    'SaaS Dark', 'Rosé Pine', 'Rosé Pine Moon', 'Catppuccin Mocha', 'Tokyo Night', 'One Dark Pro', 'Dracula', 'Nord',
  ]);
  expect(selected()).toBe('Rosé Pine Moon');
});

it('previews a different tone without changing the saved label or check mark, then restores on Escape', async () => {
  await render('paper');
  await open();
  await key('ArrowRight');
  expect(preview()).toBe('saas-dark');
  await key('End');
  expect(preview()).toBe('business');
  // The light group is shorter, so moving back from Nord lands on its final row.
  await key('ArrowLeft');
  expect(preview()).toBe('cutie');
  expect(trigger.textContent).toBe('Paper');
  expect(selected()).toBe('Paper');
  await key('Escape');
  expect(preview()).toBe('paper');
  expect(onChange).not.toHaveBeenCalled();
});

it('confirms the preview once and reflects the new theme after the settings broadcast', async () => {
  await render('paper');
  await open();
  await key('End');
  await key('ArrowUp');
  expect(preview()).toBe('dracula');
  expect(onChange).not.toHaveBeenCalled();
  await key('Enter');
  expect(onChange.mock.calls).toEqual([['dracula']]);
  expect(trigger.textContent).toBe('Paper');
  await render('dracula');
  expect(trigger.textContent).toBe('Dracula');
  expect(preview()).toBe('dracula');
});
