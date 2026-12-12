/**
 * Machine-local, per-project left-pane preferences.
 *
 * Expansion maps contain overrides only. Missing entries fall back to the
 * UI defaults, which lets newly discovered workspaces/directories appear
 * correctly without a migration. The file-tree map is bounded because large
 * repositories can otherwise grow localStorage indefinitely.
 */
import { useSyncExternalStore } from 'react';
import type { DocType, IrisWorkspace, RawTreeNode } from '@shared/types';
import { DEFAULT_WORKSPACE_PATH, sectionAncestors } from '@shared/layout';

export type LeftPaneMode = 'documents' | 'files' | 'git';

export interface LeftPaneProjectPrefs {
  mode?: LeftPaneMode;
  workspaces: Readonly<Record<string, boolean>>;
  types: Readonly<Record<string, boolean>>;
  /** Collapsed sections, keyed by leftPaneSectionKey(). Closed-only. */
  sections: Readonly<Record<string, boolean>>;
  directories: Readonly<Record<string, boolean>>;
  /** Expanded Quick Access directories, keyed by quickAccessDirKey(). Open-only. */
  quickAccess: Readonly<Record<string, boolean>>;
  /** Running-sessions area at the bottom of the pane is collapsed. */
  runningCollapsed?: boolean;
}

interface StoredProjectPrefs {
  mode?: LeftPaneMode;
  runningCollapsed?: boolean;
  workspaces?: Record<string, boolean>;
  types?: Record<string, boolean>;
  sections?: Record<string, boolean>;
  directories?: Record<string, boolean>;
  quickAccess?: Record<string, boolean>;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = 'iris.left-pane-prefs.v1';
const MAX_DIRECTORY_OVERRIDES = 500;
const EMPTY_PROJECT_PREFS: LeftPaneProjectPrefs = Object.freeze({
  workspaces: Object.freeze({}),
  types: Object.freeze({}),
  sections: Object.freeze({}),
  directories: Object.freeze({}),
  quickAccess: Object.freeze({}),
});

function browserStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function isMode(value: unknown): value is LeftPaneMode {
  return value === 'documents' || value === 'files' || value === 'git';
}

function booleanRecord(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
  );
}

function load(storage: StorageLike | undefined): Record<string, StoredProjectPrefs> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([projectRoot, value]) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
        const candidate = value as Record<string, unknown>;
        return [[projectRoot, {
          ...(isMode(candidate.mode) ? { mode: candidate.mode } : {}),
          ...(candidate.runningCollapsed === true ? { runningCollapsed: true } : {}),
          workspaces: booleanRecord(candidate.workspaces),
          types: booleanRecord(candidate.types),
          sections: booleanRecord(candidate.sections),
          directories: booleanRecord(candidate.directories),
          quickAccess: booleanRecord(candidate.quickAccess),
        } satisfies StoredProjectPrefs]];
      }),
    );
  } catch {
    return {};
  }
}

export function leftPaneTypeKey(workspacePath: string, type: DocType): string {
  return `${workspacePath}\u0000${type}`;
}

/** workspace + type + full section path (so nested sections stay distinct). */
export function leftPaneSectionKey(workspacePath: string, type: DocType, sectionPath: string): string {
  return `${workspacePath}\u0000${type}\u0000${sectionPath}`;
}

/** Project is implied by the per-project record; workspace + quick-access.txt
 *  line text + portable child path ('' for the entry itself). */
export function quickAccessDirKey(workspacePath: string, storedPath: string, childPath: string): string {
  return `${workspacePath}\u0000${storedPath}\u0000${childPath}`;
}

function hasStoredValues(prefs: StoredProjectPrefs): boolean {
  return prefs.mode !== undefined ||
    prefs.runningCollapsed === true ||
    Object.keys(prefs.workspaces ?? {}).length > 0 ||
    Object.keys(prefs.types ?? {}).length > 0 ||
    Object.keys(prefs.sections ?? {}).length > 0 ||
    Object.keys(prefs.directories ?? {}).length > 0 ||
    Object.keys(prefs.quickAccess ?? {}).length > 0;
}

function pruneRecord(
  record: Readonly<Record<string, boolean>>,
  validKeys: ReadonlySet<string>,
): Record<string, boolean> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => validKeys.has(key)));
}

export class LeftPanePrefsStore {
  private projects: Record<string, StoredProjectPrefs>;
  private readonly subscribers = new Set<() => void>();

  constructor(private readonly storage: StorageLike | undefined = browserStorage()) {
    this.projects = load(storage);
  }

  subscribe = (callback: () => void): (() => void) => {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  };

  reload(): void {
    this.projects = load(this.storage);
    this.emit();
  }

  getProject(projectRoot: string | null): LeftPaneProjectPrefs {
    if (!projectRoot) return EMPTY_PROJECT_PREFS;
    const prefs = this.projects[projectRoot];
    if (!prefs) return EMPTY_PROJECT_PREFS;
    return prefs as LeftPaneProjectPrefs;
  }

  getMode(projectRoot: string | null): LeftPaneMode {
    return this.getProject(projectRoot).mode ?? 'documents';
  }

  workspaceOpen(projectRoot: string, workspacePath: string, isRoot: boolean): boolean {
    return this.getProject(projectRoot).workspaces[workspacePath] ?? isRoot;
  }

  typeOpen(projectRoot: string, workspacePath: string, type: DocType): boolean {
    return this.getProject(projectRoot).types[leftPaneTypeKey(workspacePath, type)] ?? true;
  }

  sectionOpen(projectRoot: string, workspacePath: string, type: DocType, sectionPath: string): boolean {
    return this.getProject(projectRoot).sections[leftPaneSectionKey(workspacePath, type, sectionPath)] ?? true;
  }

  setSectionOpen(
    projectRoot: string,
    workspacePath: string,
    type: DocType,
    sectionPath: string,
    open: boolean,
  ): void {
    const current = this.projects[projectRoot] ?? {};
    const sections = { ...(current.sections ?? {}) };
    const key = leftPaneSectionKey(workspacePath, type, sectionPath);
    if (open) delete sections[key];
    else sections[key] = false;
    this.replace(projectRoot, { ...current, sections });
  }

  /** Carry collapse state across a section rename (the subtree's keys move). */
  renameSection(
    projectRoot: string,
    workspacePath: string,
    type: DocType,
    fromSection: string,
    toSection: string,
  ): void {
    const current = this.projects[projectRoot];
    if (!current?.sections) return;
    const prefix = leftPaneSectionKey(workspacePath, type, fromSection);
    const replacement = leftPaneSectionKey(workspacePath, type, toSection);
    const sections: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(current.sections)) {
      if (key === prefix || key.startsWith(`${prefix}/`)) {
        sections[replacement + key.slice(prefix.length)] = value;
      } else {
        sections[key] = value;
      }
    }
    this.replace(projectRoot, { ...current, sections });
  }

  directoryOpen(projectRoot: string, path: string, isRoot: boolean): boolean {
    return this.getProject(projectRoot).directories[path] ?? isRoot;
  }

  quickAccessDirOpen(projectRoot: string, key: string): boolean {
    return this.getProject(projectRoot).quickAccess[key] ?? false;
  }

  setQuickAccessDirOpen(projectRoot: string, key: string, open: boolean): void {
    const current = this.projects[projectRoot] ?? {};
    const quickAccess = { ...(current.quickAccess ?? {}) };
    delete quickAccess[key];
    if (open) quickAccess[key] = true;
    const keys = Object.keys(quickAccess);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_DIRECTORY_OVERRIDES))) {
      delete quickAccess[stale];
    }
    this.replace(projectRoot, { ...current, quickAccess });
  }

  setMode(projectRoot: string, mode: LeftPaneMode): void {
    const current = this.projects[projectRoot] ?? {};
    const { mode: _currentMode, ...withoutMode } = current;
    this.replace(projectRoot, mode === 'documents' ? withoutMode : { ...withoutMode, mode });
  }

  setRunningCollapsed(projectRoot: string, collapsed: boolean): void {
    const current = this.projects[projectRoot] ?? {};
    const { runningCollapsed: _current, ...rest } = current;
    this.replace(projectRoot, collapsed ? { ...rest, runningCollapsed: true } : rest);
  }

  setWorkspaceOpen(
    projectRoot: string,
    workspacePath: string,
    isRoot: boolean,
    open: boolean,
  ): void {
    const current = this.projects[projectRoot] ?? {};
    const workspaces = { ...(current.workspaces ?? {}) };
    if (open === isRoot) delete workspaces[workspacePath];
    else workspaces[workspacePath] = open;
    this.replace(projectRoot, { ...current, workspaces });
  }

  setTypeOpen(projectRoot: string, workspacePath: string, type: DocType, open: boolean): void {
    const current = this.projects[projectRoot] ?? {};
    const types = { ...(current.types ?? {}) };
    const key = leftPaneTypeKey(workspacePath, type);
    if (open) delete types[key];
    else types[key] = false;
    this.replace(projectRoot, { ...current, types });
  }

  setDirectoryOpen(projectRoot: string, path: string, isRoot: boolean, open: boolean): void {
    const current = this.projects[projectRoot] ?? {};
    const directories = { ...(current.directories ?? {}) };
    if (open === isRoot) delete directories[path];
    else {
      delete directories[path];
      directories[path] = open;
    }
    const keys = Object.keys(directories);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_DIRECTORY_OVERRIDES))) {
      delete directories[key];
    }
    this.replace(projectRoot, { ...current, directories });
  }

  revealDocument(
    projectRoot: string,
    workspacePath: string,
    type: DocType,
    sectionPath = '',
  ): void {
    const current = this.projects[projectRoot] ?? {};
    const workspaces = { ...(current.workspaces ?? {}) };
    const types = { ...(current.types ?? {}) };
    const sections = { ...(current.sections ?? {}) };
    if (workspacePath === DEFAULT_WORKSPACE_PATH) delete workspaces[workspacePath];
    else workspaces[workspacePath] = true;
    delete types[leftPaneTypeKey(workspacePath, type)];
    for (const ancestor of sectionAncestors(sectionPath)) {
      delete sections[leftPaneSectionKey(workspacePath, type, ancestor)];
    }
    this.replace(projectRoot, { ...current, workspaces, types, sections });
  }

  reconcileLens(
    projectRoot: string,
    workspacePaths: ReadonlySet<string>,
    typeKeys: ReadonlySet<string>,
    sectionKeys: ReadonlySet<string> = new Set(),
  ): void {
    const current = this.projects[projectRoot];
    if (!current) return;
    this.replace(projectRoot, {
      ...current,
      workspaces: pruneRecord(current.workspaces ?? {}, workspacePaths),
      types: pruneRecord(current.types ?? {}, typeKeys),
      sections: pruneRecord(current.sections ?? {}, sectionKeys),
    });
  }

  reconcileDirectories(projectRoot: string, directoryPaths: ReadonlySet<string>): void {
    const current = this.projects[projectRoot];
    if (!current) return;
    this.replace(projectRoot, {
      ...current,
      directories: pruneRecord(current.directories ?? {}, directoryPaths),
    });
  }

  private replace(projectRoot: string, prefs: StoredProjectPrefs): void {
    const normalized: StoredProjectPrefs = {
      ...(prefs.mode ? { mode: prefs.mode } : {}),
      ...(prefs.runningCollapsed ? { runningCollapsed: true } : {}),
      workspaces: prefs.workspaces ?? {},
      types: prefs.types ?? {},
      sections: prefs.sections ?? {},
      directories: prefs.directories ?? {},
      quickAccess: prefs.quickAccess ?? {},
    };
    const next = { ...this.projects };
    if (hasStoredValues(normalized)) next[projectRoot] = normalized;
    else delete next[projectRoot];
    const previousJson = JSON.stringify(this.projects);
    const nextJson = JSON.stringify(next);
    if (previousJson === nextJson) return;
    this.projects = next;
    try {
      this.storage?.setItem(STORAGE_KEY, nextJson);
    } catch {
      // Persistence is best-effort; the in-memory session state still works.
    }
    this.emit();
  }

  private emit(): void {
    this.subscribers.forEach((callback) => callback());
  }
}

export const leftPanePrefs = new LeftPanePrefsStore();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) leftPanePrefs.reload();
  });
}

export function useLeftPanePrefs(projectRoot: string | null): LeftPaneProjectPrefs {
  return useSyncExternalStore(
    leftPanePrefs.subscribe,
    () => leftPanePrefs.getProject(projectRoot),
  );
}

const DOC_TYPES: DocType[] = ['status', 'issue', 'report', 'misc'];

export function reconcileLensPrefs(projectRoot: string, workspaceList: readonly IrisWorkspace[]): void {
  const workspaces = new Set<string>();
  const types = new Set<string>();
  const sections = new Set<string>();
  for (const workspace of workspaceList) {
    workspaces.add(workspace.path);
    DOC_TYPES.forEach((type) => types.add(leftPaneTypeKey(workspace.path, type)));
    for (const section of workspace.sections ?? []) {
      sections.add(leftPaneSectionKey(workspace.path, section.type, section.path));
    }
    for (const doc of workspace.docs) {
      for (const ancestor of sectionAncestors(doc.sectionPath)) {
        sections.add(leftPaneSectionKey(workspace.path, doc.type, ancestor));
      }
    }
  }
  leftPanePrefs.reconcileLens(projectRoot, workspaces, types, sections);
}

export function reconcileDirectoryPrefs(projectRoot: string, root: RawTreeNode | null): void {
  const directories = new Set<string>();
  const visit = (node: RawTreeNode): void => {
    if (node.kind !== 'dir') return;
    directories.add(node.path);
    node.children?.forEach(visit);
  };
  if (root) visit(root);
  leftPanePrefs.reconcileDirectories(projectRoot, directories);
}
