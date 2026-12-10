import { expect, it, vi } from 'vitest';
import { reconcileProjections, subscribeProjectionReconcile } from './projection-reconcile';

it('keeps other mounted views recoverable when one listener fails and stops unmounted views', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const failing = subscribeProjectionReconcile(() => { throw new Error('one view failed'); });
  const refresh = vi.fn();
  const unsubscribe = subscribeProjectionReconcile(refresh);
  try {
    reconcileProjections();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    unsubscribe();
    reconcileProjections();
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
    failing();
    warn.mockRestore();
  }
});
