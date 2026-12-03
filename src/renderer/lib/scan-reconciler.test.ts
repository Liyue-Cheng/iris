import { describe, expect, it, vi } from 'vitest';
import {
  FOCUS_THROTTLE_MS,
  FORCE_EVERY,
  PERIODIC_INTERVAL_MS,
  startScanReconciler,
  type ScanReconcilerDeps,
} from './scan-reconciler';

function harness(overrides: Partial<ScanReconcilerDeps> = {}) {
  let now = 100_000;
  let tick: (() => void) | null = null;
  let activate: (() => void) | null = null;
  const rescan = vi.fn(async () => undefined);
  const deps: ScanReconcilerDeps = {
    rescan,
    isReady: () => true,
    isVisible: () => true,
    now: () => now,
    setInterval: (handler, ms) => {
      expect(ms).toBe(PERIODIC_INTERVAL_MS);
      tick = handler;
      return 1;
    },
    clearInterval: vi.fn(),
    onActivate: (handler) => {
      activate = handler;
      return () => {
        activate = null;
      };
    },
    ...overrides,
  };
  const stop = startScanReconciler(deps);
  return {
    rescan,
    stop,
    deps,
    advance: (ms: number) => {
      now += ms;
    },
    tick: () => tick?.(),
    activate: () => activate?.(),
  };
}

describe('scan reconciler', () => {
  it('scans on focus, throttled', () => {
    const h = harness();
    h.activate();
    h.activate();
    expect(h.rescan).toHaveBeenCalledTimes(1);
    expect(h.rescan).toHaveBeenLastCalledWith({ reason: 'focus' });
    h.advance(FOCUS_THROTTLE_MS);
    h.activate();
    expect(h.rescan).toHaveBeenCalledTimes(2);
  });

  it('scans periodically and forces every FORCE_EVERY-th tick', () => {
    const h = harness();
    for (let i = 0; i < FORCE_EVERY; i += 1) h.tick();
    expect(h.rescan).toHaveBeenCalledTimes(FORCE_EVERY);
    expect(h.rescan.mock.calls[0]).toEqual([{ reason: 'periodic' }]);
    expect(h.rescan.mock.calls[FORCE_EVERY - 1]).toEqual([{ reason: 'periodic', force: true }]);
  });

  it('does not poll a hidden window or without a ready project', () => {
    const hidden = harness({ isVisible: () => false });
    hidden.tick();
    expect(hidden.rescan).not.toHaveBeenCalled();
    const idle = harness({ isReady: () => false });
    idle.tick();
    idle.activate();
    expect(idle.rescan).not.toHaveBeenCalled();
  });

  it('stops listening when stopped', () => {
    const h = harness();
    h.stop();
    h.activate();
    expect(h.rescan).not.toHaveBeenCalled();
    expect(h.deps.clearInterval).toHaveBeenCalledWith(1);
  });
});
