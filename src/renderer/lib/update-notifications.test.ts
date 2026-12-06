// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppUpdateState } from '@shared/app-update';
import { CHANNELS, EVENTS } from '@shared/protocol';
import { clearNotifications, getNotifications } from '@renderer/stores/notification-store';
import { initUpdateStore } from '@renderer/stores/update-store';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));

let broadcast: ((state: AppUpdateState) => void) | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  broadcast = null;
  mocks.invoke.mockResolvedValue({ mode: 'install', phase: 'idle', currentVersion: '1.0.0' } satisfies AppUpdateState);
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      invoke: mocks.invoke,
      on: (event: string, listener: (state: AppUpdateState) => void): (() => void) => {
        if (event === EVENTS.APP_UPDATE_CHANGED) broadcast = listener;
        return () => { broadcast = null; };
      },
    },
  });
});
afterEach(() => clearNotifications());

function push(state: AppUpdateState): void {
  broadcast!(state);
}

it('announces a new version once, with an in-app action', async () => {
  await initUpdateStore();
  push({ mode: 'install', phase: 'available', currentVersion: '1.0.0', version: '1.1.0' });
  push({ mode: 'install', phase: 'available', currentVersion: '1.0.0', version: '1.1.0' });
  const notices = getNotifications();
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({
    title: 'updates.available',
    action: { label: 'updates.viewUpdate' },
  });
});

it('offers installation once the download finishes', async () => {
  await initUpdateStore();
  push({ mode: 'install', phase: 'downloaded', currentVersion: '1.0.0', version: '1.1.0', percent: 100 });
  const notice = getNotifications()[0]!;
  expect(notice).toMatchObject({ title: 'updates.downloadedNotification', sticky: true });
  expect(notice.action!.label).toBe('updates.install');
  notice.action!.run();
  expect(mocks.invoke).toHaveBeenCalledWith(CHANNELS.APP_UPDATE_INSTALL);
});

it('stays quiet for checks, failures, and up-to-date results', async () => {
  await initUpdateStore();
  push({ mode: 'install', phase: 'current', currentVersion: '1.0.0', lastCheckedAt: Date.now() });
  push({ mode: 'install', phase: 'error', currentVersion: '1.0.0', error: 'offline' });
  push({ mode: 'install', phase: 'checking', currentVersion: '1.0.0' });
  expect(getNotifications()).toHaveLength(0);
});
