import type { ArtifactEntry, AssetFolderRequest, AssetInventory, DocType, IrisWorkspace } from '@shared/types';
import { docDisplayTitle, findDocByPath } from '@renderer/lib/doc-utils';

export type AssetTab = 'artifacts' | 'resources';
export type Folder = { targetPath: string; name: string; childPath: string };
export type AssetRow = {
  id: string;
  entry: ArtifactEntry;
  request: AssetFolderRequest;
  registration: string | null;
  references: number[];
  title: string;
  parent: string;
  document: { workspace: string | null; type: DocType; section: string } | null;
  image: boolean;
  executable: boolean;
};

export function formatBytes(value: number | null): string {
  if (value === null) return '';
  if (value < 1024) return `${value} B`;
  const index = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  return `${Number((value / (1024 ** index)).toFixed(1))} ${['B', 'KiB', 'MiB', 'GiB'][index]}`;
}

export function pathId(value: string): string {
  return window.api.platform === 'win32' ? value.replaceAll('\\', '/').toLowerCase() : value;
}

function entryId(entry: ArtifactEntry): string {
  return entry.absolutePath ? pathId(entry.absolutePath) : 'raw:' + entry.path;
}

export function resourceEntries(inventory: AssetInventory): ArtifactEntry[] {
  return inventory.assets.map(item => ({
    path: item.path, absolutePath: item.absolutePath, name: item.name, projectPath: item.path,
    exists: item.exists, size: item.size, origin: 'resource', markdownUrl: item.markdownUrl,
    kind: item.kind === 'directory' ? 'directory' : 'file', error: item.exists ? null : 'missing',
    ...(item.modifiedAt !== undefined && { modifiedAt: item.modifiedAt }),
  }));
}

function parentPath(entry: ArtifactEntry, directory: string): string {
  const path = (entry.projectPath ?? entry.absolutePath ?? entry.path).replaceAll('\\', '/');
  const relative = entry.origin === 'resource' ? path.slice(directory.length + 1) : path;
  const i = relative.lastIndexOf('/');
  return i < 0 ? '' : relative.slice(0, i) || '/';
}

/** Ownership, individual registration and source citations are independent properties. */
export function assetRows(
  inventory: AssetInventory, entries: ArtifactEntry[], folder: Folder | null, workspaces: readonly IrisWorkspace[],
): AssetRow[] {
  const registered = new Map(inventory.artifacts.map(item => [entryId(item), item.path]));
  const offsets = new Map<string, number[]>();
  for (const { absolutePath, offset } of inventory.references ?? []) {
    const key = pathId(absolutePath);
    const positions = offsets.get(key) ?? [];
    positions.push(offset);
    offsets.set(key, positions);
  }
  return entries.map(entry => {
    const id = entryId(entry);
    const doc = entry.origin === 'document' && entry.projectPath ? findDocByPath(workspaces, entry.projectPath) : null;
    const workspace = doc && workspaces.find(ws => ws.path === doc.workspacePath);
    const isFile = entry.kind === 'file' && entry.exists;
    return {
      id, entry, registration: registered.get(id) ?? null, references: offsets.get(id) ?? [],
      title: doc ? docDisplayTitle(doc) : entry.name,
      document: doc && workspace ? {
        workspace: workspace.isDefault ? null : workspace.name, type: doc.type, section: doc.sectionPath,
      } : null,
      parent: doc && workspace ? [workspace.name, doc.type, doc.sectionPath].filter(Boolean).join(' / ') :
        parentPath(entry, inventory.directoryPath),
      request: {
        docPath: inventory.docPath, targetPath: folder?.targetPath ?? entry.path, childPath: folder ? entry.path : '',
      },
      image: isFile && /\.(?:png|gif|jpe?g|webp|avif|svg)$/i.test(entry.name),
      executable: /\.app$/i.test(entry.name) || (isFile &&
        /\.(?:exe|com|scr|pif|msi|msp|msix|msixbundle|appx|appxbundle|bat|cmd|sh|bash|zsh|ps1|vbs|vbe|wsf|wsh|js|jse|py|pyw|hta|reg|scf|lnk|url|command|dmg|pkg|desktop|appimage|jar|run)$/i.test(entry.name)),
    };
  });
}

export function matchesSearch(row: AssetRow, search: string): boolean {
  const needle = search.trim().toLowerCase().replaceAll('\\', '/');
  return !needle || [row.title, row.entry.path, row.entry.absolutePath, row.parent].some(value =>
    value?.toLowerCase().replaceAll('\\', '/').includes(needle));
}

/** The single right-hand slot: hand the item to the operating system, or fix
 *  its registration. Iris documents keep this in the menu, since reading them
 *  in Iris is the common case. */
export type SystemAction = 'open' | 'openFolder' | 'run' | 'repair';
export function systemAction(row: AssetRow): SystemAction | null {
  if (!row.entry.exists) return row.registration ? 'repair' : null;
  if (row.entry.origin === 'document') return null;
  if (row.entry.kind === 'directory') return 'openFolder';
  return row.executable ? 'run' : 'open';
}

export function primaryAction(row: AssetRow) {
  if (!row.entry.exists) return row.registration ? 'repair' : row.references.length ? 'jump' : 'unavailable';
  if (row.entry.kind === 'directory') return 'enter';
  if (row.entry.origin === 'document') return 'view';
  if (row.image) return 'preview';
  return row.executable ? 'reveal' : 'open';
}
