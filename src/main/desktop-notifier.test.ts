import { describe, expect, it, vi } from 'vitest';
import { EVENTS } from '@shared/protocol';
import type { DesktopNotificationRequest } from '@shared/types';
import type { NotificationSettings } from '@shared/desktop-notification-policy';
import {
  DesktopNotifier,
  parseNotificationRequest,
  type NotifiableWindow,
  type NotificationHandle,
} from './desktop-notifier';

const SETTINGS: NotificationSettings = {
  enabled: true,
  onAttention: true,
  onError: true,
  onDone: true,
  doneMinSeconds: 30,
  flashTaskbar: true,
  sound: true,
};

class FakeNotification implements NotificationHandle {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly listeners = new Map<string, (...args: any[]) => void>();
  constructor(readonly options: { title: string; body: string; silent?: boolean }) {}
  show = vi.fn();
  close = vi.fn();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): this {
    this.listeners.set(event, listener);
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    this.listeners.get(event)?.(...args);
  }
}

function fakeWindow(focused = false) {
  const focusListeners: Array<() => void> = [];
  const window = {
    id: 7,
    focused,
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => window.focused),
    isMinimized: vi.fn(() => true),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    flashFrame: vi.fn(),
    once: vi.fn((_event: 'focus', listener: () => void) => {
      focusListeners.push(listener);
    }),
    fireFocus: () => focusListeners.splice(0).forEach((listener) => listener()),
  };
  return window;
}

function setup(settings: Partial<NotificationSettings> = {}, now = { value: 0 }) {
  const created: FakeNotification[] = [];
  const send = vi.fn();
  const notifier = new DesktopNotifier({
    settings: () => ({ ...SETTINGS, ...settings }),
    isSupported: () => true,
    create: (options) => {
      const notification = new FakeNotification(options);
      created.push(notification);
      return notification;
    },
    send,
    now: () => now.value,
  });
  return { notifier, created, send };
}

const request = (patch: Partial<DesktopNotificationRequest> = {}): DesktopNotificationRequest => ({
  reason: 'attention',
  title: 'Waiting for permission · claude',
  body: 'Restrained desktop notifications',
  viewing: false,
  target: { kind: 'terminal', sessionId: 's1', scope: { root: 'E:/p', generation: 1 } },
  ...patch,
});

describe('DesktopNotifier', () => {
  it('shows an attention notice, flashes an unfocused window, and routes the click back', () => {
    const { notifier, created, send } = setup();
    const window = fakeWindow(false);
    expect(notifier.show(window as NotifiableWindow, request())).toEqual({ shown: true });
    expect(created).toHaveLength(1);
    expect(created[0]!.show).toHaveBeenCalled();
    expect(window.flashFrame).toHaveBeenCalledWith(true);

    created[0]!.emit('click');
    expect(window.restore).toHaveBeenCalled();
    expect(window.focus).toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(window, EVENTS.NOTIFICATION_ACTIVATED, request().target);

    window.fireFocus();
    expect(window.flashFrame).toHaveBeenLastCalledWith(false);
  });

  it('never notifies about the session the focused window is showing', () => {
    const { notifier, created } = setup();
    const window = fakeWindow(true);
    expect(notifier.show(window as NotifiableWindow, request({ viewing: true }))).toEqual({ shown: false, skipped: 'viewing' });
    expect(created).toHaveLength(0);
    // Same window, another session: still worth a notice, but no flash while focused.
    expect(notifier.show(window as NotifiableWindow, request({ viewing: false }))).toEqual({ shown: true });
    expect(window.flashFrame).not.toHaveBeenCalled();
  });

  it('throttles repeats of one session and reason', () => {
    const now = { value: 0 };
    const { notifier, created } = setup({}, now);
    const window = fakeWindow();
    notifier.show(window as NotifiableWindow, request());
    now.value = 5_000;
    expect(notifier.show(window as NotifiableWindow, request())).toEqual({ shown: false, skipped: 'throttled' });
    expect(notifier.show(window as NotifiableWindow, request({ reason: 'error' }))).toEqual({ shown: true });
    now.value = 31_000;
    expect(notifier.show(window as NotifiableWindow, request())).toEqual({ shown: true });
    expect(created).toHaveLength(3);
  });

  it('does not flash when the switch is off and respects disabled reasons', () => {
    const { notifier, created } = setup({ flashTaskbar: false, onDone: false });
    const window = fakeWindow();
    notifier.show(window as NotifiableWindow, request());
    expect(window.flashFrame).not.toHaveBeenCalled();
    expect(notifier.show(window as NotifiableWindow, request({ reason: 'done', durationMs: 60_000 })))
      .toEqual({ shown: false, skipped: 'reason-disabled' });
    expect(created).toHaveLength(1);
  });

  it('sends notices silently only when sound is off, including the test notice', () => {
    const loud = setup();
    loud.notifier.show(fakeWindow() as NotifiableWindow, request());
    expect(loud.created[0]!.options.silent).toBe(false);

    const quiet = setup({ sound: false });
    quiet.notifier.show(fakeWindow() as NotifiableWindow, request());
    void quiet.notifier.test(fakeWindow() as NotifiableWindow, { title: 't', body: 'b' });
    expect(quiet.created.map((n) => n.options.silent)).toEqual([true, true]);
  });

  it('reports a rejected test notification', async () => {
    const { notifier, created } = setup();
    const pending = notifier.test(fakeWindow() as NotifiableWindow, { title: 't', body: 'b' });
    created[0]!.emit('failed', {}, 'toast disabled');
    await expect(pending).resolves.toEqual({ status: 'failed', error: 'toast disabled' });
  });

  it('reports unsupported systems without creating anything', async () => {
    const create = vi.fn();
    const notifier = new DesktopNotifier({
      settings: () => SETTINGS,
      isSupported: () => false,
      create,
      send: vi.fn(),
    });
    await expect(notifier.test(fakeWindow() as NotifiableWindow, { title: 't', body: 'b' }))
      .resolves.toEqual({ status: 'unsupported' });
    expect(notifier.show(fakeWindow() as NotifiableWindow, request())).toEqual({ shown: false, skipped: 'unsupported' });
    expect(create).not.toHaveBeenCalled();
  });
});

describe('parseNotificationRequest', () => {
  it('accepts a well-formed request and rejects malformed ones', () => {
    expect(parseNotificationRequest(request())).toEqual(request());
    expect(parseNotificationRequest({ ...request(), reason: 'activity' })).toBeNull();
    expect(parseNotificationRequest({ ...request(), target: { kind: 'terminal', sessionId: 1 } })).toBeNull();
    expect(parseNotificationRequest({ ...request(), durationMs: 'long' })).toBeNull();
    expect(parseNotificationRequest(null)).toBeNull();
  });
});
