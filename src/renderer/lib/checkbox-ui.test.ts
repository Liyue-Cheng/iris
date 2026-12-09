// @vitest-environment jsdom
// Component tests live under lib/ because that is what vitest's include glob
// covers for the renderer.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Checkbox } from '@renderer/components/ui/checkbox';

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(props: Parameters<typeof Checkbox>[0]): Promise<HTMLInputElement> {
  await act(async () => {
    root.render(createElement(Checkbox, props));
  });
  const input = host.querySelector('input');
  if (!input) throw new Error('checkbox input not rendered');
  return input;
}

describe('Checkbox', () => {
  it('keeps a native checkbox input and passes the aria label through', async () => {
    const input = await render({ checked: false, 'aria-label': 'Select row' });
    expect(input.type).toBe('checkbox');
    expect(input.getAttribute('aria-label')).toBe('Select row');
    expect(input.checked).toBe(false);
  });

  it('reports toggles through onCheckedChange and follows the controlled value', async () => {
    const onCheckedChange = vi.fn();
    const input = await render({ checked: false, onCheckedChange, 'aria-label': 'Row' });
    await act(async () => input.click());
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(input.checked).toBe(false); // controlled: value comes from the prop

    const checked = await render({ checked: true, onCheckedChange, 'aria-label': 'Row' });
    expect(checked.checked).toBe(true);
  });

  it('sets the native indeterminate state without checking the box', async () => {
    const input = await render({ checked: 'indeterminate', 'aria-label': 'Select all' });
    expect(input.indeterminate).toBe(true);
    expect(input.checked).toBe(false);
  });

  it('preserves a controlled mixed state while its change is pending or rejected', async () => {
    const onCheckedChange = vi.fn();
    const input = await render({ checked: 'indeterminate', onCheckedChange });
    await act(async () => input.click());
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(input.indeterminate).toBe(true);
    expect(input.checked).toBe(false);

    await render({ checked: true, onCheckedChange });
    expect(input.indeterminate).toBe(false);
    expect(input.checked).toBe(true);
  });

  it('disables the input', async () => {
    const input = await render({ checked: false, disabled: true, 'aria-label': 'Row' });
    expect(input.disabled).toBe(true);
  });
});
