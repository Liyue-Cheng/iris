/**
 * Live asset count for the document header badge. The count is the same
 * figure the asset panel shows: internal files plus `artifacts.txt` associations.
 *
 * Kept out of the panel on purpose — the badge must be right before the panel
 * is ever opened. One `ASSET_LIST` read per document open, refreshed when the
 * watcher reports a change, with periodic/focus reconciliation for missed events.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { EVENTS } from '@shared/protocol';
import type { FsIrisChangedEvent } from '@shared/types';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { ASSET_REFRESH_RETRY_MS, listAssets } from '@renderer/lib/asset-actions';
import { assetInventoryAffected } from '@renderer/lib/asset-invalidation';
import { subscribeProjectionReconcile } from '@renderer/lib/projection-reconcile';

export function useAssetCount(docPath: string, enabled = true): number | null {
  const [count, setCount] = useState<number | null>(null);
  const scope = useSyncExternalStore(projectScopeState.subscribe, projectScopeState.get);

  useEffect(() => {
    if (!enabled || !scope) {
      setCount(null);
      return;
    }
    let alive = true;
    let latestRequest = 0;
    let refreshStartedAt: number | null = null;
    setCount(null);

    const refresh = async (background = false): Promise<void> => {
      if (!alive || !sameProjectScope(scope, projectScopeState.get())) return;
      if (background && refreshStartedAt !== null && Date.now() - refreshStartedAt < ASSET_REFRESH_RETRY_MS) return;
      const request = ++latestRequest;
      refreshStartedAt = Date.now();
      const isCurrent = (): boolean => alive && request === latestRequest &&
        sameProjectScope(scope, projectScopeState.get());
      try {
        const inventory = await listAssets(docPath);
        if (isCurrent()) {
          setCount(inventory.assets.length + inventory.artifacts.length);
        }
      } catch {
        // A failed read leaves the badge hidden rather than showing a stale one.
        if (isCurrent()) setCount(null);
      } finally {
        if (isCurrent()) refreshStartedAt = null;
      }
    };
    const off = window.api.on<FsIrisChangedEvent>(EVENTS.FS_IRIS_CHANGED, (event) => {
      if (assetInventoryAffected(event, docPath, scope)) void refresh();
    });
    const offReconcile = subscribeProjectionReconcile(() => { void refresh(true); });
    void refresh();
    return () => {
      alive = false;
      off();
      offReconcile();
    };
  }, [docPath, enabled, scope]);

  return count;
}
