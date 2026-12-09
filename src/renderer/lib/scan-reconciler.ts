/**
 * @file lib/scan-reconciler.ts
 * @purpose Safety net under the watcher-driven projection: re-scan the open
 *   project when the window regains focus and periodically while visible.
 *
 * The watcher and the renderer's scan lane are meant to deliver every change,
 * but a change they miss would otherwise stay invisible until some unrelated
 * file changes (issue 2026-12-02 新建文档扫描不到的潜在问题). Directory
 * listings are never cached, so an ordinary scan picks up any missing
 * document; every FORCE_EVERY-th periodic scan also bypasses the parse cache.
 * Main logs any difference a reconciliation finds that no event reported.
 */
import type { ScanReason } from '@shared/types';
import { reconcileProjections } from './projection-reconcile';

export const FOCUS_THROTTLE_MS = 5_000;
export const PERIODIC_INTERVAL_MS = 60_000;
/** Only mounted document/asset projections: no project-wide scan at this rate. */
export const PROJECTION_INTERVAL_MS = 5_000;
/** Every 10th periodic scan (≈ 10 minutes) re-reads every document. */
export const FORCE_EVERY = 10;

export interface ScanReconcilerDeps {
  rescan(options: { force?: boolean; reason: ScanReason }): Promise<void>;
  reconcile(): void;
  /** A project is open and committed. */
  isReady(): boolean;
  /** The window is visible (document.visibilityState === 'visible'). */
  isVisible(): boolean;
  now(): number;
  setInterval(handler: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  /** Subscribe to "window became focused/visible"; returns unsubscribe. */
  onActivate(handler: () => void): () => void;
}

export function startScanReconciler(deps: ScanReconcilerDeps): () => void {
  let lastActivateScan = Number.NEGATIVE_INFINITY;
  let ticks = 0;

  const run = (options: { force?: boolean; reason: ScanReason }): void => {
    if (!deps.isReady()) return;
    deps.rescan(options).catch(() => {
      // Failures surface through the projection health state.
    });
  };

  const stopActivate = deps.onActivate(() => {
    if (!deps.isReady() || !deps.isVisible()) return;
    const now = deps.now();
    if (now - lastActivateScan < FOCUS_THROTTLE_MS) return;
    lastActivateScan = now;
    deps.reconcile();
    run({ reason: 'focus', force: true });
  });

  const interval = deps.setInterval(() => {
    // Hidden windows do not poll; the next focus scan catches up.
    if (!deps.isVisible()) return;
    ticks += 1;
    run({ reason: 'periodic', ...(ticks % FORCE_EVERY === 0 ? { force: true } : {}) });
  }, PERIODIC_INTERVAL_MS);

  const projectionInterval = deps.setInterval(() => {
    if (deps.isReady() && deps.isVisible()) deps.reconcile();
  }, PROJECTION_INTERVAL_MS);

  return () => {
    stopActivate();
    deps.clearInterval(interval);
    deps.clearInterval(projectionInterval);
  };
}

/** Browser wiring for the renderer process. */
export function startBrowserScanReconciler(
  rescan: ScanReconcilerDeps['rescan'],
  isReady: () => boolean,
): () => void {
  return startScanReconciler({
    rescan,
    reconcile: reconcileProjections,
    isReady,
    isVisible: () => document.visibilityState === 'visible',
    now: () => Date.now(),
    setInterval: (handler, ms) => window.setInterval(handler, ms),
    clearInterval: (handle) => window.clearInterval(handle as number),
    onActivate: (handler) => {
      const onFocus = (): void => handler();
      const onVisibility = (): void => {
        if (document.visibilityState === 'visible') handler();
      };
      window.addEventListener('focus', onFocus);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        window.removeEventListener('focus', onFocus);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    },
  });
}
