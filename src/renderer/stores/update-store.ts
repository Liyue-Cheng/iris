import { useSyncExternalStore } from 'react';
import type { AppUpdateState } from '@shared/app-update';
import { CHANNELS, EVENTS } from '@shared/protocol';
import { translate } from '@renderer/i18n';
import { notify } from './notification-store';

let state: AppUpdateState | null = null;
const subscribers = new Set<() => void>();
const notified = new Set<string>();

function receive(next: AppUpdateState): void {
  state = next;
  subscribers.forEach((subscriber) => subscriber());
  const version = next.version;
  if (!version) return;
  if (next.phase === 'available' && !notified.has(`available:${version}`)) {
    notified.add(`available:${version}`);
    notify({
      dedupeKey: `update:available:${version}`,
      level: 'info',
      title: translate('updates.available', { version }),
      message: translate('updates.notification'),
      action: {
        label: translate('updates.viewUpdate'),
        run: () => {
          // Lazy import keeps the settings dialog (which renders this store)
          // out of the store's module graph.
          void import('@renderer/components/settings/SettingsDialog')
            .then(({ openSettings }) => openSettings('about'))
            .catch(() => undefined);
        },
      },
    });
  }
  if (next.phase === 'downloaded' && !notified.has(`downloaded:${version}`)) {
    notified.add(`downloaded:${version}`);
    notify({
      dedupeKey: `update:downloaded:${version}`,
      level: 'info',
      sticky: true,
      title: translate('updates.downloadedNotification', { version }),
      message: translate('updates.notificationReady'),
      action: {
        label: translate('updates.install'),
        run: () => { void window.api.invoke(CHANNELS.APP_UPDATE_INSTALL).catch(() => undefined); },
      },
    });
  }
}

export async function initUpdateStore(): Promise<void> {
  let received = false;
  window.api.on<AppUpdateState>(EVENTS.APP_UPDATE_CHANGED, (next) => { received = true; receive(next); });
  const initial = await window.api.invoke<undefined, AppUpdateState>(CHANNELS.APP_UPDATE_GET);
  if (!received) receive(initial);
}

export function useUpdateState(): AppUpdateState | null {
  return useSyncExternalStore((subscriber) => {
    subscribers.add(subscriber);
    return () => { subscribers.delete(subscriber); };
  }, () => state);
}
