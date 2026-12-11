/**
 * @file src/main/desktop-notifier.ts
 * @purpose Turn renderer-detected session events into system notifications.
 *
 * The renderer knows what changed (it owns the session projections, document
 * titles and the shown session); main owns the facts it cannot fake — OS
 * window focus, machine settings — and the Electron Notification API. The
 * policy itself lives in @shared/desktop-notification-policy.
 *
 * Clicking a notification restores and focuses the window that raised it and
 * hands the target back to that same renderer, so multi-window routing needs
 * no lookup: a notification always belongs to its sender.
 */
import { EVENTS } from '@shared/protocol';
import {
  desktopNotificationSkip,
  NotificationThrottle,
  type NotificationSettings,
} from '@shared/desktop-notification-policy';
import type {
  DesktopNotificationRequest,
  DesktopNotificationShowResult,
  DesktopNotificationTestResult,
} from '@shared/types';

/** The slice of Electron's Notification this module uses. */
export interface NotificationHandle {
  show(): void;
  close(): void;
  on(event: 'click' | 'close', listener: () => void): unknown;
  on(event: 'failed', listener: (event: unknown, error: string) => void): unknown;
}

/** The slice of BrowserWindow this module uses. */
export interface NotifiableWindow {
  id: number;
  isDestroyed(): boolean;
  isFocused(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  flashFrame(flag: boolean): void;
  once(event: 'focus', listener: () => void): unknown;
}

export interface DesktopNotifierDeps {
  settings: () => NotificationSettings;
  isSupported: () => boolean;
  create: (options: { title: string; body: string; silent?: boolean }) => NotificationHandle;
  send: (window: NotifiableWindow, channel: string, payload: unknown) => void;
  now?: () => number;
  log?: (message: string, error?: unknown) => void;
}

/** Notifications still reachable from the Action Center keep their handlers. */
const MAX_RETAINED = 32;
const TITLE_MAX = 120;
const BODY_MAX = 300;

export class DesktopNotifier {
  private readonly throttle = new NotificationThrottle();
  private readonly retained: NotificationHandle[] = [];
  private readonly flashing = new WeakSet<NotifiableWindow>();

  constructor(private readonly deps: DesktopNotifierDeps) {}

  show(window: NotifiableWindow, request: DesktopNotificationRequest): DesktopNotificationShowResult {
    if (window.isDestroyed()) return { shown: false, skipped: 'disabled' };
    const settings = this.deps.settings();
    const skip = desktopNotificationSkip(settings, {
      reason: request.reason,
      windowFocused: window.isFocused(),
      viewing: request.viewing,
      ...(request.durationMs !== undefined ? { durationMs: request.durationMs } : {}),
    });
    if (skip) return { shown: false, skipped: skip };
    if (!this.deps.isSupported()) return { shown: false, skipped: 'unsupported' };

    const now = this.deps.now?.() ?? Date.now();
    const key = `${window.id}:${request.target.kind}:${request.target.sessionId}:${request.reason}`;
    if (!this.throttle.admit(key, now)) return { shown: false, skipped: 'throttled' };

    const notification = this.deps.create({
      title: clip(request.title, TITLE_MAX),
      body: clip(request.body, BODY_MAX),
      silent: !settings.sound,
    });
    notification.on('click', () => {
      this.release(notification);
      this.reveal(window);
      if (!window.isDestroyed()) {
        this.deps.send(window, EVENTS.NOTIFICATION_ACTIVATED, request.target);
      }
    });
    notification.on('failed', (_event, error) => {
      this.release(notification);
      this.deps.log?.(`desktop notification failed: ${error}`);
    });
    this.retain(notification);
    notification.show();

    if (request.reason === 'attention' && settings.flashTaskbar && !window.isFocused()) {
      this.flash(window);
    }
    return { shown: true };
  }

  /**
   * One test notification, regardless of focus or switches. `sent` means the
   * system accepted it; whether the OS lets it surface (focus assist, a
   * per-app toggle) is outside what Electron can report.
   */
  test(window: NotifiableWindow, content: { title: string; body: string }): Promise<DesktopNotificationTestResult> {
    if (!this.deps.isSupported()) return Promise.resolve({ status: 'unsupported' });
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: DesktopNotificationTestResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const notification = this.deps.create({
        title: clip(content.title, TITLE_MAX),
        body: clip(content.body, BODY_MAX),
        silent: !this.deps.settings().sound,
      });
      notification.on('click', () => {
        this.release(notification);
        this.reveal(window);
      });
      notification.on('failed', (_event, error) => {
        this.release(notification);
        finish({ status: 'failed', error: String(error) });
      });
      // 'failed' (Windows) arrives promptly when the toast is rejected.
      const timer = setTimeout(() => finish({ status: 'sent' }), 1500);
      this.retain(notification);
      try {
        notification.show();
      } catch (error) {
        this.release(notification);
        finish({ status: 'failed', error: error instanceof Error ? error.message : String(error) });
      }
    });
  }

  private reveal(window: NotifiableWindow): void {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  private flash(window: NotifiableWindow): void {
    if (this.flashing.has(window)) return;
    this.flashing.add(window);
    window.flashFrame(true);
    window.once('focus', () => {
      this.flashing.delete(window);
      if (!window.isDestroyed()) window.flashFrame(false);
    });
  }

  private retain(notification: NotificationHandle): void {
    this.retained.push(notification);
    while (this.retained.length > MAX_RETAINED) this.retained.shift();
  }

  private release(notification: NotificationHandle): void {
    const index = this.retained.indexOf(notification);
    if (index !== -1) this.retained.splice(index, 1);
  }
}

function clip(text: string, max: number): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

/** IPC payload guard: the renderer is trusted code, but the wire is not typed. */
export function parseNotificationRequest(value: unknown): DesktopNotificationRequest | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v['reason'] !== 'attention' && v['reason'] !== 'error' && v['reason'] !== 'done') return null;
  if (typeof v['title'] !== 'string' || typeof v['body'] !== 'string') return null;
  if (typeof v['viewing'] !== 'boolean') return null;
  const duration = v['durationMs'];
  if (duration !== undefined && (typeof duration !== 'number' || !Number.isFinite(duration))) return null;
  const target = v['target'] as Record<string, unknown> | undefined;
  if (!target || (target['kind'] !== 'terminal' && target['kind'] !== 'iris-agent')) return null;
  if (typeof target['sessionId'] !== 'string') return null;
  const scope = target['scope'] as Record<string, unknown> | undefined;
  if (!scope || typeof scope['root'] !== 'string' || typeof scope['generation'] !== 'number') return null;
  return {
    reason: v['reason'],
    title: v['title'],
    body: v['body'],
    viewing: v['viewing'],
    ...(duration !== undefined ? { durationMs: duration as number } : {}),
    target: {
      kind: target['kind'],
      sessionId: target['sessionId'],
      scope: { root: scope['root'], generation: scope['generation'] },
    },
  };
}
