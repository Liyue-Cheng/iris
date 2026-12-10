/** Re-read mounted projections when a filesystem notification was missed. */
const listeners = new Set<() => void>();

export function subscribeProjectionReconcile(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function reconcileProjections(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (error) {
      // One projection must not prevent the other views from catching up.
      console.warn('[projection-reconcile] refresh failed', error);
    }
  }
}
