// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NumberInput, type NumberInputProps } from '@renderer/components/ui/number-input';
import { NumberCommitInput } from '@renderer/components/settings/primitives';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const dispatch = vi.hoisted(() => vi.fn());
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch } }));
vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));

let host: HTMLDivElement;
let root: Root;
let input: HTMLInputElement;
const onCommit = vi.fn();
const zoom = { min: 75, max: 150, step: 5, value: 100, unit: '%' };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  onCommit.mockClear();
  dispatch.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(props: Omit<NumberInputProps, 'onCommit'>): void {
  act(() => root.render(createElement(NumberInput, { ...props, onCommit })));
  input = host.querySelector('input')!;
}

function edit(text: string): void {
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function key(name: string, isComposing = false): void {
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, isComposing }));
  });
}

it('accepts a pasted unit and leaves an invalid submission editable without writing a prefix or a limit', () => {
  render(zoom);
  for (const raw of ['105junk', '1e2', '151', '', '75.2.5']) {
    edit(raw);
    key('Enter');
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(host.querySelector('[role=alert]')).not.toBeNull();
    act(() => input.blur());
    expect(input.value).toBe('100');
  }
  edit('125%');
  key('Enter');
  expect(onCommit.mock.calls).toEqual([[125]]);
});

it('keeps a draft through broadcasts and composing keys, then cancels to the latest value', () => {
  render(zoom);
  edit('115');
  render({ ...zoom, value: 90 });
  for (const name of ['Enter', 'ArrowUp', 'Escape']) key(name, true);
  expect(input.value).toBe('115');
  expect(document.activeElement).toBe(input);
  key('Escape');
  expect(input.value).toBe('90');
  expect(onCommit).not.toHaveBeenCalled();
});

it('preserves fractional values off the step grid and avoids binary floating point noise', () => {
  render({ min: 1, max: 2, step: 0.1, value: 1.25 });
  act(() => { input.focus(); input.blur(); });
  edit('1,15');
  key('ArrowDown');
  expect(onCommit.mock.calls).toEqual([[1.05]]);
  render({ min: 1, max: 2, step: 0.1, value: 1.05 });
  edit('1,25');
  act(() => input.blur());
  expect(onCommit).toHaveBeenLastCalledWith(1.25);
});

it('keeps one tab stop, reports limits and disables the corresponding controls', () => {
  render({ ...zoom, value: 75 });
  const [minus, plus] = host.querySelectorAll('button');
  expect(input.getAttribute('role')).toBe('spinbutton');
  expect(input.getAttribute('aria-valuetext')).toBe('75 %');
  expect(minus!.disabled).toBe(true);
  expect(plus!.tabIndex).toBe(-1);
  key('ArrowDown');
  expect(onCommit).not.toHaveBeenCalled();
  key('End');
  expect(onCommit).toHaveBeenCalledWith(150);
  render({ ...zoom, value: 150 });
  expect(plus!.disabled).toBe(true);
  key('Home');
  expect(onCommit).toHaveBeenLastCalledWith(75);
  render({ ...zoom, disabled: true });
  expect([minus!.disabled, plus!.disabled, input.disabled]).toEqual([true, true, true]);
});

it('previews repeated steps while held and submits only the displayed value on release', () => {
  vi.useFakeTimers();
  render(zoom);
  const plus = host.querySelectorAll('button')[1]!;
  act(() => {
    const down = new MouseEvent('pointerdown', { bubbles: true, button: 0 });
    plus.dispatchEvent(Object.assign(down, { isPrimary: true }));
  });
  act(() => { vi.advanceTimersByTime(450); });
  act(() => { vi.advanceTimersByTime(100); });
  expect(input.value).toBe('110');
  expect(onCommit).not.toHaveBeenCalled();
  act(() => plus.click());
  expect(onCommit.mock.calls).toEqual([[110]]);
});

it('accumulates rapid steps while the settings store is still broadcasting older values', async () => {
  const finish: Array<() => void> = [];
  dispatch.mockImplementation(() => new Promise<void>((resolve) => finish.push(resolve)));
  const show = (value: number) => root.render(createElement(NumberCommitInput, {
    ...zoom, value, setError: vi.fn(), patch: (n) => ({ appearance: { uiZoom: n / 100 } }),
  }));
  act(() => show(100));
  input = host.querySelector('input')!;
  key('ArrowUp');
  key('ArrowUp');
  expect(dispatch.mock.calls).toEqual([
    ['settings.update', { appearance: { uiZoom: 1.05 } }],
    ['settings.update', { appearance: { uiZoom: 1.1 } }],
  ]);
  await act(async () => { show(105); finish[0]!(); });
  expect(input.value).toBe('110');
  await act(async () => { show(110); finish[1]!(); });
  act(() => show(90));
  expect(input.value).toBe('90');
});

it('exposes pending edits in a plain integer field without saving empty or malformed counts', () => {
  const onEditStateChange = vi.fn();
  render({ min: 1, value: 128000, integer: true, onEditStateChange });
  expect(host.querySelector('button')).toBeNull();
  for (const raw of ['', '0', '1.5', '1,000', '9007199254740992']) {
    edit(raw);
    expect(onEditStateChange).toHaveBeenLastCalledWith('invalid');
    act(() => input.blur());
  }
  edit('256000');
  expect(onEditStateChange).toHaveBeenLastCalledWith('dirty');
  act(() => input.blur());
  expect(onEditStateChange).toHaveBeenLastCalledWith('clean');
  expect(onCommit.mock.calls).toEqual([[256000]]);
});
