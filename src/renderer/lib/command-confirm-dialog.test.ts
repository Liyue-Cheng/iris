// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProjectCommandConfirmation } from '@shared/types';

vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));

import {
  CommandConfirmDialog,
  commandConfirmDialog,
  type CommandConfirmResult,
} from '@renderer/components/ui/command-confirm-dialog';

const confirmation: ProjectCommandConfirmation = {
  token: 'token-1', description: 'Start dev server', command: 'npm run dev', cwd: 'E:\projects\demo',
  terminal: 'iris', repeat: 'restart', stops: null, canRemember: true, legacyNotice: false,
};
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(CommandConfirmDialog)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

// Wrapped in an object: returning the pending promise from an async function would await it.
async function ask(value: Partial<ProjectCommandConfirmation> = {}): Promise<{ answer: Promise<CommandConfirmResult> }> {
  let answer!: Promise<CommandConfirmResult>;
  await act(async () => { answer = commandConfirmDialog({ ...confirmation, ...value }); });
  return { answer };
}
const button = (pattern: RegExp): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find(node => pattern.test(node.textContent ?? ''))!;
const checkbox = (): HTMLInputElement => document.querySelector('input[type="checkbox"]')!;
const text = (): string => document.body.textContent ?? '';

it('shows exactly what will run and defaults to cancel', async () => {
  const { answer: result } = await ask({ stops: 'npm run old-dev' });
  expect(text()).toContain('npm run dev');
  expect(text()).toContain('E:\projects\demo');
  expect(text()).toContain('npm run old-dev');
  expect(checkbox().checked).toBe(false);
  expect(document.activeElement).toBe(button(/^dialog\.defaultCancel$/));
  await act(async () => (document.activeElement as HTMLElement).click());
  expect(await result).toBe('cancel');
});

it('runs once unless the person ticks remember, and says so on the button', async () => {
  const { answer: once } = await ask();
  await act(async () => button(/confirmRunOnce/).click());
  expect(await once).toBe('once');

  const { answer: remembered } = await ask({ token: 'token-2' });
  expect(checkbox().checked).toBe(false);
  await act(async () => checkbox().click());
  expect(button(/confirmRunOnce/)).toBeUndefined();
  await act(async () => button(/confirmRememberRun/).click());
  expect(await remembered).toBe('remember');
});

it('treats Escape as cancel', async () => {
  const { answer: result } = await ask();
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(await result).toBe('cancel');
});

it('makes hidden and direction-changing characters visible', async () => {
  const { answer: result } = await ask({ command: 'echo safe\u202e && rm -rf .\x1b[2K' });
  const shown = document.querySelector('pre')?.textContent;
  expect(shown).toBe('echo safe⟨U+202E⟩ && rm -rf .␛[2K');
  await act(async () => button(/^dialog\.defaultCancel$/).click());
  await result;
});

it('cannot offer to remember when this device cannot store authorizations', async () => {
  const { answer: result } = await ask({ canRemember: false, legacyNotice: true });
  expect(checkbox().disabled).toBe(true);
  expect(text()).toMatch(/confirmLegacy/);
  await act(async () => button(/confirmRunOnce/).click());
  expect(await result).toBe('once');
});
