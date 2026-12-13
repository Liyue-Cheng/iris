import type { IrisWorkspace } from '@shared/types';

export interface RawTreeQuickAccessConnection {
  workspacePath: string;
  workspaceName: string;
  entry: IrisWorkspace['quickAccess']['entries'][number];
}

export function quickAccessTargetKey(path: string, windows = navigator.platform.toLowerCase().includes('win')): string {
  return windows ? path.toLowerCase() : path;
}

export function indexQuickAccessConnections(
  workspaces: readonly IrisWorkspace[],
  windows = navigator.platform.toLowerCase().includes('win'),
): Map<string, RawTreeQuickAccessConnection[]> {
  const index = new Map<string, RawTreeQuickAccessConnection[]>();
  for (const workspace of workspaces) {
    for (const entry of workspace.quickAccess.entries) {
      if (!entry.absolutePath) continue;
      const key = quickAccessTargetKey(entry.absolutePath, windows);
      const current = index.get(key) ?? [];
      current.push({ workspacePath: workspace.path, workspaceName: workspace.name, entry });
      index.set(key, current);
    }
  }
  return index;
}
