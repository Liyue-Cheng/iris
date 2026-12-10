// @vitest-environment jsdom
// Component tests live under lib/ because that is what vitest's include glob
// covers for the renderer.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CountBadge } from '@renderer/components/ui/count-badge';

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

async function render(count: number | null): Promise<void> {
  await act(async () => {
    root.render(createElement(CountBadge, { count }));
  });
}

describe('CountBadge', () => {
  it('renders the count in the button corner', async () => {
    await render(4);
    expect(host.textContent).toBe('4');
    expect(host.querySelector('span')?.className).toContain('absolute');
  });

  it('renders nothing at zero or without a count', async () => {
    await render(0);
    expect(host.textContent).toBe('');
    await render(null);
    expect(host.textContent).toBe('');
  });
});
