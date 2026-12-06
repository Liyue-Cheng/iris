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
  if (next.phase === 'available' && next.version && !notified.has(next.version)) {
    notified.add(next.version);
    notify({
      dedupeKey: `update:${next.version}`, level: 'info',
      title: translate('updates.available', { version: next.version }),
      message: translate('updates.notification'),
      action: {
        label: translate('settings.aboutReleases'),
        run: () => { void window.api.invoke(CHANNELS.APP_OPEN_EXTERNAL_LINK, { id: 'releases' }).catch(() => undefined); },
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
