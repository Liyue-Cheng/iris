// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppUpdateState } from '@shared/app-update';
import { CHANNELS } from '@shared/protocol';
import { UpdatePanel } from '@renderer/components/settings/UpdatePanel';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { I18N_RESOURCES } from '@shared/i18n/resources';

const i18n = i18next.createInstance();

const mocks = vi.hoisted(() => ({
  state: { mode: 'manual', phase: 'current', currentVersion: '1.0.0' } as AppUpdateState,
  invoke: vi.fn(),
  dispatch: vi.fn(),
}));
vi.mock('@renderer/stores/update-store', () => ({ useUpdateState: () => mocks.state }));
vi.mock('@renderer/stores/settings-store', () => ({ useSettings: () => ({ behavior: { autoCheckUpdates: true } }) }));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: mocks.dispatch } }));

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  await i18n.init({ resources: I18N_RESOURCES, lng: 'en-US', fallbackLng: 'en-US', interpolation: { escapeValue: false } });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.invoke.mockResolvedValue(undefined);
  mocks.dispatch.mockResolvedValue(undefined);
  mocks.state = { mode: 'manual', phase: 'current', currentVersion: '1.0.0' };
  Object.defineProperty(window, 'api', { configurable: true, value: { invoke: mocks.invoke } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

async function render(): Promise<void> {
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(UpdatePanel))));
}
function button(key: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((element) => element.textContent === i18n.t(key));
}

it('renders the background check as the shared switch, not a raw checkbox', async () => {
  await render();
  const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]');
  expect(toggle).not.toBeNull();
  expect(toggle!.getAttribute('aria-checked')).toBe('true');
  expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  await act(async () => toggle!.click());
  expect(mocks.dispatch).toHaveBeenCalledWith('settings.update', { behavior: { autoCheckUpdates: false } });
});

it('manual builds offer the download page and never an installer step', async () => {
  mocks.state = { mode: 'manual', phase: 'available', currentVersion: '1.0.0', version: '1.1.0', notes: '<script>bad()</script>' };
  await render();
  expect(button('updates.download')).toBeUndefined();
  expect(button('updates.install')).toBeUndefined();
  expect(host.textContent).toContain(i18n.t('updates.manualIntro'));
  expect(host.querySelector('script')).toBeNull();
  expect(host.textContent).toContain('<script>bad()</script>');
  await act(async () => button('updates.openDownloadPage')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_OPEN_EXTERNAL_LINK, { id: 'releases' });
});

it('installation requires a separate click after downloading', async () => {
  mocks.state = { mode: 'install', phase: 'available', currentVersion: '1.0.0', version: '1.1.0' };
  await render();
  expect(button('updates.install')).toBeUndefined();
  await act(async () => button('updates.download')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_DOWNLOAD);
  mocks.state = { ...mocks.state, phase: 'downloaded', percent: 100 };
  await render();
  expect(mocks.invoke).not.toHaveBeenCalledWith(CHANNELS.APP_UPDATE_INSTALL);
  await act(async () => button('updates.install')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_INSTALL);
});

it.each(['downloadNetwork', 'downloadProxy', 'downloadRateLimited'] as const)('a %s failure retries the download, not the whole check', async error => {
  mocks.state = { mode: 'install', phase: 'error', currentVersion: '1.0.0', version: '1.1.0', error };
  await render();
  expect(host.textContent).toContain(i18n.t(`updates.errors.${error}`));
  expect(button('updates.check')).toBeUndefined();
  expect(button('updates.retryCheck')).toBeUndefined();
  await act(async () => button('updates.retryDownload')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_DOWNLOAD);
  expect(button('updates.viewRelease')).toBeDefined();
});

it('a missing manifest leads with manual download and keeps a retry as secondary', async () => {
  mocks.state = { mode: 'install', phase: 'error', currentVersion: '1.0.0', error: 'sourceMissing' };
  await render();
  expect(host.textContent).toContain(i18n.t('updates.errors.sourceMissing'));
  await act(async () => button('updates.openDownloadPage')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_OPEN_EXTERNAL_LINK, { id: 'releases' });
  await act(async () => button('updates.retryCheck')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_CHECK);
});

it('shows download progress with a cancel action', async () => {
  mocks.state = { mode: 'install', phase: 'downloading', currentVersion: '1.0.0', version: '1.1.0', percent: 42, transferred: 42_000_000, total: 100_000_000, bytesPerSecond: 2_000_000 };
  await render();
  const bar = host.querySelector('[role="progressbar"]');
  expect(bar).not.toBeNull();
  expect(bar!.getAttribute('aria-valuenow')).toBe('42');
  expect(host.textContent).toContain('42%');
  await act(async () => button('updates.cancelDownload')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_CANCEL_DOWNLOAD);
});

it('development builds show the explanation and no update actions', async () => {
  mocks.state = { mode: 'disabled', phase: 'idle', currentVersion: '1.0.0' };
  await render();
  expect(host.textContent).toContain(i18n.t('updates.disabled'));
  expect(button('updates.check')).toBeUndefined();
  expect(button('updates.viewRelease')).toBeUndefined();
  expect(host.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
});

it('an up-to-date build offers a check and the release page', async () => {
  await render();
  await act(async () => button('updates.check')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_CHECK);
  await act(async () => button('updates.viewRelease')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_OPEN_EXTERNAL_LINK, { id: 'releases' });
});

it.each(['zh-CN', 'en-US'])('renders actual version text and accessible progress in %s', async locale => {
  await i18n.changeLanguage(locale);
  for (const phase of ['available', 'downloading', 'downloaded'] as const) {
    mocks.state = { mode: 'install', phase, currentVersion: '1.0.0', version: '1.2.0' };
    await render();
    expect(host.textContent).toContain('1.2.0');
    expect(host.innerHTML).not.toContain('{{');
    if (phase === 'downloading') {
      expect(host.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toContain('1.2.0');
    }
  }
});

it.each(['zh-CN', 'en-US'])('shows installation failure and preserves retry/manual actions in %s', async locale => {
  await i18n.changeLanguage(locale);
  mocks.state = { mode: 'install', phase: 'downloaded', currentVersion: '1.0.0', version: '1.2.0', error: 'install' };
  await render();
  expect(host.textContent).toContain(i18n.t('updates.errors.install'));
  expect(host.textContent).not.toContain(i18n.t('updates.downloaded', { version: '1.2.0' }));
  await act(async () => button('updates.install')!.click());
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_INSTALL);
  expect(button('updates.viewRelease')).toBeDefined();
});
