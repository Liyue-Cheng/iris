// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppUpdateState } from '@shared/app-update';
import { CHANNELS } from '@shared/protocol';
import { UpdatePanel } from '@renderer/components/settings/UpdatePanel';

const mocks = vi.hoisted(() => ({
  state: { mode: 'manual', phase: 'available', currentVersion: '1.0.0', version: '1.1.0', notes: '<script>bad()</script>' } as AppUpdateState,
  invoke: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/stores/update-store', () => ({ useUpdateState: () => mocks.state }));
vi.mock('@renderer/stores/settings-store', () => ({ useSettings: () => ({ behavior: { autoCheckUpdates: true } }) }));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: vi.fn() } }));
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks(); mocks.invoke.mockResolvedValue(undefined);
  mocks.state = { mode: 'manual', phase: 'available', currentVersion: '1.0.0', version: '1.1.0', notes: '<script>bad()</script>' };
  Object.defineProperty(window, 'api', { configurable: true, value: { invoke: mocks.invoke } });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
async function render(): Promise<void> { await act(async () => root.render(createElement(UpdatePanel))); }
function button(key: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((element) => element.textContent === key);
}
it('manual builds expose releases but no installer and render release notes as text', async () => {
  await render();
  expect(button('updates.download')).toBeUndefined(); expect(button('updates.install')).toBeUndefined();
  expect(host.querySelector('script')).toBeNull(); expect(host.textContent).toContain('<script>bad()</script>');
  await act(async () => button('settings.aboutReleases')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_OPEN_EXTERNAL_LINK, { id: 'releases' });
});
it('installation requires a separate click after downloading', async () => {
  mocks.state.mode = 'install'; await render();
  expect(button('updates.install')).toBeUndefined();
  await act(async () => button('updates.download')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_DOWNLOAD);
  mocks.state.phase = 'downloaded'; await render();
  expect(mocks.invoke).not.toHaveBeenCalledWith(CHANNELS.APP_UPDATE_INSTALL);
  await act(async () => button('updates.install')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_INSTALL);
});
it('shows retry and manual fallback after an interrupted download', async () => {
  mocks.state = { ...mocks.state, mode: 'install', phase: 'error', error: 'download' }; await render();
  expect(host.textContent).toContain('updates.downloadError');
  expect(button('updates.download')!.disabled).toBe(false);
  expect(button('settings.aboutReleases')).toBeDefined();
});
it('disables checking in a development build', async () => {
  mocks.state.mode = 'disabled'; await render();
  expect(button('updates.check')!.disabled).toBe(true);
  expect(host.textContent).toContain('updates.disabled');
});
