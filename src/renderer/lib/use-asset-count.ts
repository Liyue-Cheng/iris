/**
 * Live asset count for the document header badge. The count is the same
 * figure the asset panel shows: internal files plus `links.txt` associations.
 *
 * Kept out of the panel on purpose — the badge must be right before the panel
 * is ever opened. One `ASSET_LIST` read per document open, refreshed when the
 * watcher reports a change to the document or its companion directory.
 */
import { useEffect, useState } from 'react';
import { EVENTS } from '@shared/protocol';
import { companionAssetPath } from '@shared/layout';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { listAssets } from '@renderer/lib/asset-actions';

export function useAssetCount(docPath: string, enabled = true): number | null {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) {
      setCount(null);
      return;
    }
    let alive = true;
    setCount(null);

    const refresh = async (): Promise<void> => {
      const scope = projectScopeState.get();
      try {
        const inventory = await listAssets(docPath);
        if (alive && sameProjectScope(scope, projectScopeState.get())) {
          setCount(inventory.assets.length + inventory.associated.length);
        }
      } catch {
        // A failed read leaves the badge hidden rather than showing a stale one.
        if (alive) setCount(null);
      }
    };
    void refresh();

    const directory = companionAssetPath(docPath);
    const off = window.api.on<{ changes: Array<{ path: string }> }>(EVENTS.FS_IRIS_CHANGED, (event) => {
      if (
        event.changes.some(
          (change) => change.path === docPath || change.path.startsWith(`${directory}/`),
        )
      ) {
        void refresh();
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [docPath, enabled]);

  return count;
}
