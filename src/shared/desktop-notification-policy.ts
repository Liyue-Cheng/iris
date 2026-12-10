/**
 * Desktop notification policy — the one place that decides whether a
 * candidate notification reaches the operating system.
 *
 * Restraint is the point: a notice is only worth an interruption when the
 * person is not already looking at the session, the kind of event is one they
 * asked for, and the same session has not just said the same thing.
 */
import type {
  DesktopNotificationReason,
  DesktopNotificationSkip,
  Settings,
} from './types';

export type NotificationSettings = Settings['notifications'];

/** Same session + same reason inside this window is noise, not news. */
export const DESKTOP_NOTIFICATION_COOLDOWN_MS = 30_000;

export interface NotificationCandidate {
  reason: DesktopNotificationReason;
  /** The owning window has OS focus. */
  windowFocused: boolean;
  /** The session is the one shown in that window. */
  viewing: boolean;
  /** Observed work before `done`; undefined when unknown. */
  durationMs?: number;
}

export function desktopNotificationSkip(
  settings: NotificationSettings,
  candidate: NotificationCandidate,
): DesktopNotificationSkip | null {
  if (!settings.enabled) return 'disabled';
  if (!reasonEnabled(settings, candidate.reason)) return 'reason-disabled';
  if (candidate.reason === 'done' && settings.doneMinSeconds > 0) {
    // Unknown duration: the work was not observed starting (renderer reload,
    // a reporter that jumped straight to done) — too uncertain to interrupt.
    if (candidate.durationMs === undefined) return 'too-short';
    if (candidate.durationMs < settings.doneMinSeconds * 1000) return 'too-short';
  }
  if (candidate.windowFocused && candidate.viewing) return 'viewing';
  return null;
}

function reasonEnabled(settings: NotificationSettings, reason: DesktopNotificationReason): boolean {
  switch (reason) {
    case 'attention':
      return settings.onAttention;
    case 'error':
      return settings.onError;
    case 'done':
      return settings.onDone;
  }
}

/** Per-key cooldown. Keys are opaque; callers include window and session. */
export class NotificationThrottle {
  private readonly last = new Map<string, number>();

  constructor(private readonly cooldownMs = DESKTOP_NOTIFICATION_COOLDOWN_MS) {}

  /** True (and records the hit) when the key is outside its cooldown. */
  admit(key: string, now: number): boolean {
    const previous = this.last.get(key);
    if (previous !== undefined && now - previous < this.cooldownMs) return false;
    this.last.set(key, now);
    if (this.last.size > 512) this.prune(now);
    return true;
  }

  private prune(now: number): void {
    for (const [key, at] of this.last) {
      if (now - at >= this.cooldownMs) this.last.delete(key);
    }
  }
}
