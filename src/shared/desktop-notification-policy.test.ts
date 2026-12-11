import { describe, expect, it } from 'vitest';
import {
  desktopNotificationSkip,
  NotificationThrottle,
  type NotificationSettings,
} from './desktop-notification-policy';

const ON: NotificationSettings = {
  enabled: true,
  onAttention: true,
  onError: true,
  onDone: true,
  doneMinSeconds: 30,
  flashTaskbar: true,
  sound: true,
};

const away = { windowFocused: false, viewing: false };

describe('desktop notification policy', () => {
  it('respects the master switch and each event switch', () => {
    expect(desktopNotificationSkip({ ...ON, enabled: false }, { reason: 'attention', ...away })).toBe('disabled');
    expect(desktopNotificationSkip({ ...ON, onAttention: false }, { reason: 'attention', ...away })).toBe('reason-disabled');
    expect(desktopNotificationSkip({ ...ON, onError: false }, { reason: 'error', ...away })).toBe('reason-disabled');
    expect(desktopNotificationSkip({ ...ON, onDone: false }, { reason: 'done', durationMs: 60_000, ...away }))
      .toBe('reason-disabled');
    expect(desktopNotificationSkip(ON, { reason: 'attention', ...away })).toBeNull();
    expect(desktopNotificationSkip(ON, { reason: 'error', ...away })).toBeNull();
  });

  it('stays quiet only when the window is focused on that very session', () => {
    expect(desktopNotificationSkip(ON, { reason: 'attention', windowFocused: true, viewing: true })).toBe('viewing');
    expect(desktopNotificationSkip(ON, { reason: 'attention', windowFocused: true, viewing: false })).toBeNull();
    expect(desktopNotificationSkip(ON, { reason: 'attention', windowFocused: false, viewing: true })).toBeNull();
  });

  it('drops short or unmeasured work for done, unless the threshold is zero', () => {
    expect(desktopNotificationSkip(ON, { reason: 'done', durationMs: 29_999, ...away })).toBe('too-short');
    expect(desktopNotificationSkip(ON, { reason: 'done', ...away })).toBe('too-short');
    expect(desktopNotificationSkip(ON, { reason: 'done', durationMs: 30_000, ...away })).toBeNull();
    expect(desktopNotificationSkip({ ...ON, doneMinSeconds: 0 }, { reason: 'done', ...away })).toBeNull();
    // The threshold is about done only.
    expect(desktopNotificationSkip(ON, { reason: 'error', durationMs: 1, ...away })).toBeNull();
  });

  it('throttles one key without affecting others', () => {
    const throttle = new NotificationThrottle(1000);
    expect(throttle.admit('a', 0)).toBe(true);
    expect(throttle.admit('a', 999)).toBe(false);
    expect(throttle.admit('b', 999)).toBe(true);
    expect(throttle.admit('a', 1000)).toBe(true);
  });
});
