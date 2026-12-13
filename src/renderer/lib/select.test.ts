// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Select, type SelectProps } from '@renderer/components/ui/select';

const options = [
  { value: 'cards', label: 'Cards' },
  { value: 'layered', label: 'Layered' },
  { value: 'columns', label: 'Three columns', detail: 'Experimental', disabled: true },
  { value: 'floating', label: 'Floating' },
];
const onChange = vi.fn();
const onPreview = vi.fn();
let host: HTMLDivElement;
let root: Root;
let trigger: HTMLButtonElement;
const originalScroll = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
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

async function render(props: Partial<Omit<SelectProps<string>, 'groups'>> = {}): Promise<void> {
  await act(async () => root.render(createElement(Select<string>, {
    value: 'layered', options, onChange, onPreview, ariaLabel: 'Layout style', ...props,
  })));
  trigger = host.querySelector('[role=combobox]')!;
}

async function key(key: string): Promise<void> {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    // Radix defers arrow navigation and returns focus after the portal unmounts.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function open(): Promise<void> {
  trigger.focus();
  await key('ArrowDown');
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
}

it('opens on the current choice, previews without selecting, skips disabled items and cancels', async () => {
  await render();
  await open();
  const selected = document.querySelector('[role=option][aria-selected=true]');
  expect(selected?.textContent).toBe('Layered');
  expect(document.activeElement).toBe(selected);
  await key('ArrowDown');
  expect(onPreview).toHaveBeenLastCalledWith('floating');
  expect(selected?.getAttribute('aria-selected')).toBe('true');
  expect(trigger.textContent).toBe('Layered');
  await key('Escape');
  expect(onChange).not.toHaveBeenCalled();
  expect(onPreview).toHaveBeenLastCalledWith(null);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
});

it('requires confirmation for typeahead and never re-applies the current option', async () => {
  await render();
  trigger.focus();
  await key('f');
  await open();
  await key('Enter');
  expect(onChange).not.toHaveBeenCalled();
  await open();
  await key('f');
  expect(onPreview).toHaveBeenLastCalledWith('floating');
  expect(onChange).not.toHaveBeenCalled();
  await key('Enter');
  expect(onChange.mock.calls).toEqual([['floating']]);
});

it('can reapply the same preset without replacing the prompt', async () => {
  await render({ value: '', placeholder: 'Preset', options: [{ value: '128000', label: '128K' }] });
  for (let i = 0; i < 2; i++) {
    await open();
    await key('Enter');
    expect(trigger.textContent).toBe('Preset');
  }
  expect(onChange.mock.calls).toEqual([['128000'], ['128000']]);
});

it('disables empty and unavailable selectors', async () => {
  await render({ options: [] });
  expect(trigger.disabled).toBe(true);
  await render({ disabled: true });
  expect(trigger.disabled).toBe(true);
  expect(trigger.textContent).toBe('Layered');
});
