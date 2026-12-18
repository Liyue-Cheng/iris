/** The header and its dialog share a single watcher, query and error state. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { EVENTS } from '@shared/protocol';
import type { AssetInventory, FsIrisChangedEvent } from '@shared/types';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { ASSET_REFRESH_RETRY_MS, assetErrorMessage, listAssets } from '@renderer/lib/asset-actions';
import { assetInventoryAffected } from '@renderer/lib/asset-invalidation';
import { subscribeProjectionReconcile } from '@renderer/lib/projection-reconcile';

export interface AssetSource {
  inventory: AssetInventory | null;
  error: string | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

export function assetCounts(inventory: AssetInventory) {
  const artifacts = inventory.artifacts.length;
  const resources = inventory.assets.filter(entry => entry.exists !== false).length;
  const artifactErrors = inventory.artifacts.filter(entry => entry.exists === false);
  const resourceErrors = inventory.assets.filter(entry => entry.exists === false);
  const errors = new Set([...artifactErrors, ...resourceErrors].map(entry => entry.absolutePath ?? entry.path)).size;
  return { artifacts, resources, errors, artifactErrors: artifactErrors.length, resourceErrors: resourceErrors.length,
    badge: artifacts || resources };
}

export function useAssetInventory(docPath: string, enabled = true): AssetSource {
  const scope = useSyncExternalStore(projectScopeState.subscribe, projectScopeState.get);
  const identity = JSON.stringify([scope?.root, scope?.generation, docPath, enabled]);
  const [data, setData] = useState<Omit<AssetSource, 'refresh'> & { identity: string } | null>(null);
  const trigger = useRef<() => Promise<void>>(async () => {});
  const refresh = useCallback(() => trigger.current(), []);

  useEffect(() => {
    setData(null);
    if (!enabled || !scope) return;
    let alive = true;
    let latestRequest = 0;
    let started: number | null = null;

    const refresh = async (background = false): Promise<void> => {
      if (!alive || !sameProjectScope(scope, projectScopeState.get())) return;
      if (background && started !== null && Date.now() - started < ASSET_REFRESH_RETRY_MS) return;
      const request = ++latestRequest;
      started = Date.now();
      const current = () => alive && request === latestRequest && sameProjectScope(scope, projectScopeState.get());
      if (!background) setData(prev => ({
        identity, inventory: prev?.identity === identity ? prev.inventory : null, error: null, loading: true,
      }));
      try {
        const inventory = await listAssets(docPath);
        if (current()) setData({ identity, inventory, error: null, loading: false });
      } catch (error) {
        if (current()) setData({ identity, inventory: null,
          error: assetErrorMessage(error), loading: false });
      } finally {
        if (current()) started = null;
      }
    };
    trigger.current = refresh;
    const off = window.api.on<FsIrisChangedEvent>(EVENTS.FS_IRIS_CHANGED, event => {
      if (assetInventoryAffected(event, docPath, scope)) void refresh();
    });
    const offReconcile = subscribeProjectionReconcile(() => { void refresh(true); });
    void refresh();
    return () => {
      alive = false;
      off();
      offReconcile();
    };
  }, [docPath, enabled, scope, identity]);

  return data?.identity === identity ? { ...data, refresh } :
    { inventory: null, loading: enabled && !!scope, error: null, refresh };
}
