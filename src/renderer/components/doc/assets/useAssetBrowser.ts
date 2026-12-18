import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AssetFolderListing, AssetInventory } from '@shared/types';
import { useProject } from '@renderer/stores/project-store';
import { ASSET_REFRESH_RETRY_MS, assetErrorMessage, listAssetFolder } from '@renderer/lib/asset-actions';
import { assetRows, matchesSearch, resourceEntries, type AssetRow, type Folder, type AssetTab } from './model';

type Location = { folder: Folder | null; query: string; grid: boolean };
const root: Location = { folder: null, query: '', grid: false };

function useFolder(inventory: AssetInventory | null, folder: Folder | null) {
  const [state, setState] = useState<{ folder: Folder; listing?: AssetFolderListing; error?: string } | null>(null);
  const running = useRef<{ folder: Folder; time: number } | null>(null);

  useEffect(() => {
    running.current = null;
    setState(null);
    return () => { running.current = null; };
  }, [folder]);

  useEffect(() => {
    if (!inventory || !folder) return;
    if (running.current?.folder === folder && Date.now() - running.current.time < ASSET_REFRESH_RETRY_MS) return;
    const request = { folder, time: Date.now() };
    running.current = request;
    void listAssetFolder({ docPath: inventory.docPath, targetPath: folder.targetPath, childPath: folder.childPath })
      .then(listing => {
        if (running.current === request) setState({ folder, listing });
      }).catch(error => {
        if (running.current === request) setState({ folder, error: assetErrorMessage(error) });
      }).finally(() => { if (running.current === request) running.current = null; });
  }, [inventory, folder]);

  return state?.folder === folder ? state : null;
}

export function useAssetBrowser(inventory: AssetInventory | null) {
  const { scan } = useProject();
  const [active, setActive] = useState<AssetTab | null>(null);
  const [locations, setLocations] = useState<Record<AssetTab, Location>>({ artifacts: root, resources: root });
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [lostFolder, setLostFolder] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const anchor = useRef<string | null>(null);
  const tab = active ?? (inventory?.artifacts.length ? 'artifacts' : 'resources');
  const { folder, query, grid } = locations[tab];
  const update = (patch: Partial<Location>, at: AssetTab = tab) =>
    setLocations(prev => ({ ...prev, [at]: { ...prev[at], ...patch } }));

  // Decide once per open, without stealing the active tab on a later watcher event.
  useEffect(() => {
    if (inventory && active === null) setActive(tab);
  }, [inventory, active, tab]);

  const top = useMemo(() => inventory ?
    tab === 'artifacts' ? inventory.artifacts : resourceEntries(inventory) : [], [inventory, tab]);
  const valid = !folder || !inventory || top.some(entry =>
    entry.path === folder.targetPath && entry.kind === 'directory' && entry.exists);
  useEffect(() => {
    if (valid) return;
    setLocations(prev => ({ ...prev, [tab]: { ...prev[tab], folder: null, query: '' } }));
    setLostFolder(true);
    setSelection(null);
    setPreview(null);
  }, [valid, tab]);

  const sub = useFolder(inventory, valid ? folder : null);
  const entries = folder ? sub?.listing?.children : top;
  const rows = useMemo(() => inventory && entries ?
    assetRows(inventory, entries, folder, scan?.workspaces ?? []).filter(row => matchesSearch(row, query)) : [],
    [inventory, entries, folder, scan?.workspaces, query]);
  const images = rows.filter(row => row.image);
  const selected = rows.filter(row => selection?.has(row.id));
  const registerable = selected.filter(row => row.entry.exists && !row.registration);
  const removable = selected.filter(row => !!row.registration);

  const locationKey = JSON.stringify([tab, folder?.targetPath, folder?.childPath, query, grid]);
  const ready = !!entries && !!inventory;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && ready) element.scrollTop = positions.current.get(locationKey) ?? 0;
  }, [locationKey, ready]);

  const reset = () => {
    setSelection(null);
    setPreview(null);
    setLostFolder(false);
    anchor.current = null;
  };
  const switchTab = (next: AssetTab) => { if (next !== tab) { reset(); setActive(next); } };
  const go = (next: Folder | null) => { reset(); update({ folder: next, query: '' }); };
  const enter = (row: AssetRow) => go(folder ? { ...folder, childPath: row.entry.path } :
    { targetPath: row.entry.path, name: row.title, childPath: '' });
  const showResources = (selecting = false) => {
    reset();
    update({ folder: null, query: '' }, 'resources');
    setActive('resources');
    if (selecting) setSelection(new Set());
  };
  const select = (row: AssetRow, range: boolean) => {
    if (!row.entry.exists && !row.registration) return;
    const ids = new Set(selection);
    const from = rows.findIndex(item => item.id === anchor.current);
    const to = rows.indexOf(row);
    if (range && from >= 0 && to >= 0) {
      for (const item of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) {
        if (item.entry.exists || item.registration) ids.add(item.id);
      }
    } else {
      if (ids.has(row.id)) ids.delete(row.id);
      else ids.add(row.id);
      anchor.current = row.id;
    }
    setSelection(ids);
  };
  const selectAll = () => {
    const available = rows.filter(row => row.entry.exists || row.registration);
    setSelection(new Set(selected.length === available.length ? [] : available.map(row => row.id)));
  };

  return {
    tab, folder, grid, hasGrid: locations.artifacts.grid || locations.resources.grid,
    query, ready, sub, rows, images, preview, setPreview, scroller, switchTab, update,
    go, enter, showResources, selection, selected, registerable, removable, select, selectAll, reset,
    lostFolder, setLostFolder,
    rememberScroll: () => {
      if (ready && scroller.current) positions.current.set(locationKey, scroller.current.scrollTop);
    },
  };
}

export type AssetBrowser = ReturnType<typeof useAssetBrowser>;
