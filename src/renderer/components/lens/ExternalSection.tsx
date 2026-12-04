import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FilePlus,
  FileWarning,
  Folder,
  FolderOpen,
  FolderPlus,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type {
  ExternalChildIdentity,
  ExternalDirChild,
  ExternalDirListing,
  ExternalMovePlacement,
  ExternalPathEntry,
  ExternalPathIdentity,
  WorkspaceExternalPaths,
} from '@shared/types';
import { cn } from '@renderer/lib/utils';
import { runProjectAction } from '@renderer/lib/action-runtime';
import { writeClipboardText } from '@renderer/lib/clipboard';
import { editorStore } from '@renderer/stores/editor-store';
import { useLensPrefs } from '@renderer/stores/lens-prefs';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { projectStore } from '@renderer/stores/project-store';
import { resolveSystemFilePaths, setExternalPathDragData } from '@renderer/lib/doc-drag';
import {
  beginExternalOrderDrag,
  endExternalOrderDrag,
  entryDropPlacement,
  externalOrderSource,
  isNoopMove,
  reorderEntries,
} from '@renderer/lib/external-order-drag';
import { externalDirKey, leftPanePrefs, useLeftPanePrefs } from '@renderer/lib/left-pane-prefs';
import { fileIcon } from '@renderer/lib/file-icon';
import {
  addExternalPath,
  externalIdentity,
  listExternalDir,
  moveExternalPath,
  openExternalPath,
  pickExternalPath,
  removeExternalPath,
  revealExternalPath,
} from '@renderer/lib/external-actions';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';

interface DropIndicator {
  line: number;
  placement: ExternalMovePlacement;
}

export function ExternalSection({
  external,
}: {
  external: WorkspaceExternalPaths;
}): JSX.Element {
  const { t } = useTranslation();
  const { filter } = useLensPrefs();
  // The rows come from the project snapshot (the `external` prop) — the one
  // ordered source every projection shares. A local copy refreshed by its own
  // query could land late and overwrite a newer snapshot (issue 2026-12-02,
  // follow-up finding 10). The only local state is the order of a move still
  // in flight, shown over the snapshot until the move settles.
  const [pendingOrder, setPendingOrder] = useState<WorkspaceExternalPaths['entries'] | null>(null);
  const inventory = pendingOrder ? { ...external, entries: pendingOrder } : external;
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [indicator, setIndicator] = useState<DropIndicator | null>(null);
  const dragDepth = useRef(0);
  const adding = useRef(false);
  const moving = useRef(false);

  const clearDrag = (): void => {
    dragDepth.current = 0;
    setDragging(false);
    setIndicator(null);
  };

  useEffect(() => {
    window.addEventListener('drop', clearDrag);
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('blur', clearDrag);
    return () => {
      window.removeEventListener('drop', clearDrag);
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('blur', clearDrag);
    };
  }, []);

  /** Re-project the project this action started in (no-op after a switch). */
  const refresh = async (scope = projectScopeState.get()): Promise<void> => {
    if (scope) await projectStore.rescanScope(scope);
  };

  const add = async (kind: 'file' | 'directory'): Promise<void> => {
    const scope = projectScopeState.get();
    if (!scope || adding.current) return;
    adding.current = true;
    setBusy(true);
    try {
      await runProjectAction(
        { title: t('external.addFailed'), dedupeKey: `external:add:${external.workspacePath}`, concurrency: 'independent' },
        async () => {
          const target = await pickExternalPath(kind);
          if (!target || !sameProjectScope(scope, projectScopeState.get())) return;
          await addExternalPath(external.workspacePath, target);
          await refresh(scope);
        },
      );
    } finally {
      adding.current = false;
      setBusy(false);
    }
  };

  const reorder = async (
    source: ExternalPathIdentity,
    target: ExternalPathEntry,
    placement: ExternalMovePlacement,
  ): Promise<void> => {
    const scope = projectScopeState.get();
    if (!scope || moving.current || adding.current) return;
    if (isNoopMove(inventory.entries, source.line, target.line, placement)) return;
    moving.current = true;
    // Optimistic order until the move settles and the rescan lands.
    setPendingOrder(reorderEntries(inventory.entries, source.line, target.line, placement));
    try {
      await runProjectAction(
        { title: t('external.moveFailed'), dedupeKey: `external:move:${external.workspacePath}` },
        async () => {
          try {
            await moveExternalPath({
              source,
              target: { line: target.line, storedPath: target.storedPath },
              placement,
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw message.includes('WriteConflict') ? new Error(t('external.moveConflict')) : error;
          } finally {
            if (sameProjectScope(scope, projectScopeState.get())) await refresh(scope).catch(() => undefined);
            setPendingOrder(null);
          }
        },
      );
    } finally {
      moving.current = false;
      setPendingOrder(null);
    }
  };

  const acceptsFiles = (event: DragEvent<HTMLDivElement>): boolean =>
    event.dataTransfer.types.includes('Files') || event.dataTransfer.files.length > 0;

  const dropFiles = async (files: File[]): Promise<void> => {
    const scope = projectScopeState.get();
    if (!scope || adding.current) return;
    adding.current = true;
    setBusy(true);
    setOpen(true);
    try {
      await runProjectAction(
        { title: t('external.addFailed'), dedupeKey: `external:add:${external.workspacePath}`, concurrency: 'independent' },
        async () => {
          const resolved = resolveSystemFilePaths(files, window.api.getPathForFile);
          const failures: string[] = [];
          if (resolved.length < files.length || files.length === 0) {
            failures.push(t('external.dropPathFailed'));
          }
          // Serialize writes to the same manifest and keep valid files in a mixed drop.
          for (const target of new Set(resolved)) {
            if (!sameProjectScope(scope, projectScopeState.get())) return;
            try {
              await addExternalPath(external.workspacePath, target);
            } catch (error) {
              failures.push(`${target}: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          if (!sameProjectScope(scope, projectScopeState.get())) return;
          await refresh(scope);
          if (failures.length > 0) throw new Error(failures.join('\n'));
        },
      );
    } finally {
      adding.current = false;
      setBusy(false);
    }
  };

  const visible = inventory.entries.filter((entry) => {
    if (!filter) return true;
    const query = filter.toLowerCase();
    return entry.name.toLowerCase().includes(query) || entry.storedPath.toLowerCase().includes(query);
  });

  return (
    <div
      role="region"
      aria-label="External"
      aria-busy={busy}
      className={cn(
        'group/section relative rounded-md transition-colors',
        dragging && 'bg-accent/50 ring-1 ring-inset ring-primary',
      )}
      onDragEnter={(event) => {
        if (!acceptsFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepth.current += 1;
        if (!adding.current) setDragging(true);
      }}
      onDragOver={(event) => {
        // Entry blocks stop their own reorder dragover, so one arriving here
        // is over a gap or the header: no slot, and no stale line either.
        if (externalOrderSource(event.dataTransfer, external.workspacePath)) setIndicator(null);
        if (!acceptsFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = adding.current ? 'none' : 'copy';
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setIndicator(null);
        }
        event.stopPropagation();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(event) => {
        clearDrag();
        if (!acceptsFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        // Snapshot FileList before the browser clears the drag data store.
        void dropFiles(Array.from(event.dataTransfer.files)).catch(() => undefined);
      }}
    >
      <div className="flex items-center gap-1 pr-1">
        <button
          type="button"
          aria-label={open ? t('layout.collapse') : t('layout.expand')}
          onClick={() => setOpen((value) => !value)}
          className="shrink-0 px-1 py-0.5 text-muted-foreground hover:text-foreground"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-2 py-1 text-xs font-medium uppercase tracking-wider text-muted-foreground hover:text-foreground"
        >
          <Link2 className="h-3.5 w-3.5" />
          External
          <span className="ml-1 font-normal text-muted-foreground/60">{visible.length}</span>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label={t('external.adding')} />}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={busy}
              aria-label={t('external.add')}
              className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => void add('file').catch(() => undefined)}>
              <FilePlus /> {t('external.addFile')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void add('directory').catch(() => undefined)}>
              <FolderPlus /> {t('external.addFolder')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open && (
        <div className="pb-1">
          {visible.map((entry) => (
            <ExternalRow
              key={`${entry.line}:${entry.storedPath}`}
              workspacePath={external.workspacePath}
              entry={entry}
              onChanged={() => refresh()}
              indicator={indicator?.line === entry.line ? indicator.placement : null}
              onIndicator={setIndicator}
              onReorder={(source, placement) => {
                setIndicator(null);
                void reorder(source, entry, placement).catch(() => undefined);
              }}
            />
          ))}
          {visible.length === 0 && (
            <div className="mx-1 mb-1 rounded-md border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
              {t(inventory.entries.length === 0 ? 'external.dropHint' : 'common.empty')}
            </div>
          )}
        </div>
      )}
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-md border border-dashed border-primary bg-background/95 px-3 py-1 text-xs font-medium text-primary" role="status">
          <Link2 className="h-4 w-4 shrink-0" />
          <span>{t('external.dropRelease')}</span>
        </div>
      )}
    </div>
  );
}

function InsertionLine({ placement }: { placement: ExternalMovePlacement }): JSX.Element {
  return (
    <div
      aria-hidden="true"
      data-drop-indicator={placement}
      className={cn(
        'pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-primary',
        placement === 'before' ? '-top-px' : '-bottom-px',
      )}
    />
  );
}

function useExternalDirOpen(key: string): [boolean, (open: boolean) => void] {
  const projectRoot = projectScopeState.get()?.root ?? null;
  const prefs = useLeftPanePrefs(projectRoot);
  const open = prefs.external[key] ?? false;
  const setOpen = useCallback((value: boolean) => {
    if (projectRoot) leftPanePrefs.setExternalDirOpen(projectRoot, key, value);
  }, [projectRoot, key]);
  return [open, setOpen];
}

function ExternalRow({
  workspacePath,
  entry,
  onChanged,
  indicator,
  onIndicator,
  onReorder,
}: {
  workspacePath: string;
  entry: ExternalPathEntry;
  onChanged: () => Promise<void>;
  indicator: ExternalMovePlacement | null;
  onIndicator: (indicator: DropIndicator | null) => void;
  onReorder: (source: ExternalPathIdentity, placement: ExternalMovePlacement) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const identity = externalIdentity(workspacePath, entry);
  const canUse = entry.exists && entry.absolutePath !== null;
  const directory = canUse && entry.kind === 'directory';
  const [expanded, setExpanded] = useExternalDirOpen(externalDirKey(workspacePath, entry.storedPath, ''));
  const [reloadToken, setReloadToken] = useState(0);
  const rowRef = useRef<HTMLButtonElement>(null);
  const open = (): void => {
    void editorStore.flushBeforeSwitch('before-external-action').then((ready) => {
      if (ready) void openExternalPath(identity).catch(() => undefined);
    });
  };
  const remove = async (): Promise<void> => {
    await runProjectAction(
      { title: t('external.removeFailed'), dedupeKey: `external:remove:${workspacePath}:${entry.line}` },
      async () => {
        await removeExternalPath(identity);
        await onChanged();
      },
    );
  };
  // The drop target is the whole entry block (header + expanded children), so
  // the indicator can only ever mark the block's outer edges: the line between
  // a header and its own children is not a slot in external.txt.
  const placementAt = (event: DragEvent<HTMLDivElement>): ExternalMovePlacement =>
    entryDropPlacement(
      event.clientY,
      event.currentTarget.getBoundingClientRect(),
      directory && expanded ? { overHeader: !!rowRef.current?.contains(event.target as Node) } : null,
    );
  const row = (
    <button
      ref={rowRef}
      type="button"
      aria-disabled={!canUse}
      aria-expanded={directory ? expanded : undefined}
      // Unavailable entries still occupy a line, so they can be reordered too.
      draggable
      onDragStart={(event) => {
        if (entry.absolutePath && canUse) setExternalPathDragData(event.dataTransfer, entry.absolutePath);
        beginExternalOrderDrag(event.dataTransfer, identity);
        event.dataTransfer.effectAllowed = canUse ? 'copyMove' : 'move';
      }}
      onDragEnd={() => {
        endExternalOrderDrag();
        onIndicator(null);
      }}
      onClick={() => {
        if (directory) setExpanded(!expanded);
        else if (canUse) open();
      }}
      aria-label={entry.absolutePath ?? entry.storedPath}
      className={cn(
        'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm leading-tight',
        canUse ? 'hover:bg-muted' : 'cursor-default text-muted-foreground/60',
      )}
    >
      <span className="flex w-3 shrink-0 items-center justify-center text-muted-foreground">
        {entry.error && <FileWarning className="h-3.5 w-3.5 text-[var(--rp-gold)]" />}
        {directory && (expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />)}
      </span>
      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      {directory && (
        expanded
          ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          : <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      )}
    </button>
  );
  return (
    <div
      className="relative"
      onDragOver={(event) => {
        const source = externalOrderSource(event.dataTransfer, workspacePath);
        if (!source) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        const placement = placementAt(event);
        if (indicator !== placement) onIndicator({ line: entry.line, placement });
      }}
      onDrop={(event) => {
        const source = externalOrderSource(event.dataTransfer, workspacePath);
        if (!source) return;
        event.preventDefault();
        event.stopPropagation();
        onReorder(source, placementAt(event));
        endExternalOrderDrag();
      }}
    >
      {indicator && <InsertionLine placement={indicator} />}
      <div>
        <ContextMenu>
          <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuLabel className="max-w-64 truncate">{entry.storedPath}</ContextMenuLabel>
            <ContextMenuItem disabled={!canUse} onClick={open}>
              <ExternalLink /> {t('common.openDefault')}
            </ContextMenuItem>
            <ContextMenuItem disabled={!canUse} onClick={() => void revealExternalPath(identity).catch(() => undefined)}>
              <FolderOpen /> {t('common.reveal')}
            </ContextMenuItem>
            {directory && (
              <ContextMenuItem
                onClick={() => {
                  if (expanded) setReloadToken((value) => value + 1);
                  else setExpanded(true);
                }}
              >
                <RefreshCw /> {t('common.refresh')}
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem disabled={!entry.absolutePath} onClick={() => entry.absolutePath && void writeClipboardText(entry.absolutePath)}>
              <Copy /> {t('external.copyAbsolutePath')}
            </ContextMenuItem>
            <ContextMenuItem onClick={() => void writeClipboardText(entry.storedPath)}>
              <Copy /> {t('external.copyStoredPath')}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem className="text-destructive focus:text-destructive" onClick={() => void remove().catch(() => undefined)}>
              <Trash2 /> {t('external.remove')}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
      {directory && expanded && (
        <ExternalDirChildren
          key={reloadToken}
          identity={{ ...identity, childPath: '' }}
          depth={1}
        />
      )}
    </div>
  );
}

type DirState =
  | { status: 'loading' }
  | { status: 'ready'; listing: ExternalDirListing }
  | { status: 'error'; message: string };

/** One lazily read directory level. Mounting reads it; collapsing unmounts
 *  it, so re-expanding (or a manual refresh) always reads the disk again. */
function ExternalDirChildren({
  identity,
  depth,
}: {
  identity: ExternalChildIdentity;
  depth: number;
}): JSX.Element {
  const { t } = useTranslation();
  const [state, setState] = useState<DirState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    listExternalDir(identity)
      .then((listing) => { if (!cancelled) setState({ status: 'ready', listing }); })
      .catch((error: unknown) => {
        if (cancelled) return;
        const raw = error instanceof Error ? error.message : String(error);
        setState({ status: 'error', message: raw.replace(/^.*\[ExternalPathManager\]\s*/, '') });
      });
    return () => { cancelled = true; };
    // identity fields are primitives; the object itself is rebuilt each render.
  }, [identity.workspacePath, identity.storedPath, identity.line, identity.childPath]);

  const indent = { paddingLeft: `${depth * 12 + 8}px` };
  if (state.status === 'loading') {
    return (
      <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground" style={indent}>
        <Loader2 className="h-3 w-3 animate-spin" /> {t('common.loading')}
      </div>
    );
  }
  if (state.status === 'error') {
    return (
      <div role="alert" className="break-all py-1 pr-2 text-xs text-destructive" style={indent}>
        {t('external.listDirFailed', { message: state.message })}
      </div>
    );
  }
  const { listing } = state;
  return (
    <div>
      {listing.children.map((child) => (
        <ExternalChildNode
          key={child.childPath}
          identity={identity}
          child={child}
          depth={depth}
        />
      ))}
      {listing.total === 0 && (
        <div className="py-1 text-xs text-muted-foreground" style={indent}>{t('external.emptyDir')}</div>
      )}
      {listing.truncated && (
        <button
          type="button"
          className="block w-full truncate py-1 pr-2 text-left text-xs text-muted-foreground hover:text-foreground hover:underline"
          style={indent}
          onClick={() => void openExternalPath({ ...identity, childPath: listing.childPath }).catch(() => undefined)}
        >
          {t('external.moreItems', { count: listing.total - listing.children.length })}
        </button>
      )}
    </div>
  );
}

function ExternalChildNode({
  identity,
  child,
  depth,
}: {
  identity: ExternalChildIdentity;
  child: ExternalDirChild;
  depth: number;
}): JSX.Element {
  const { t } = useTranslation();
  const directory = child.kind === 'directory';
  const target: ExternalChildIdentity = { ...identity, childPath: child.childPath };
  const [expanded, setExpanded] = useExternalDirOpen(
    externalDirKey(identity.workspacePath, identity.storedPath, child.childPath),
  );
  const [reloadToken, setReloadToken] = useState(0);
  const open = (): void => {
    void editorStore.flushBeforeSwitch('before-external-action').then((ready) => {
      if (ready) void openExternalPath(target).catch(() => undefined);
    });
  };
  const Icon = directory ? (expanded ? FolderOpen : Folder) : fileIcon(child.name);
  const row = (
    <button
      type="button"
      draggable
      onDragStart={(event) => setExternalPathDragData(event.dataTransfer, child.absolutePath)}
      onClick={() => {
        if (directory) setExpanded(!expanded);
        else open();
      }}
      aria-expanded={directory ? expanded : undefined}
      aria-label={child.absolutePath}
      className="flex w-full items-center gap-1.5 rounded-sm py-1 pr-2 text-left text-[13px] leading-tight hover:bg-muted"
      style={{ paddingLeft: `${depth * 12 + 8}px` }}
    >
      <span className="flex w-3 shrink-0 items-center justify-center text-muted-foreground">
        {directory && (expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />)}
      </span>
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{child.name}</span>
    </button>
  );
  return (
    <div>
      <ContextMenu>
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuLabel className="max-w-64 truncate">{child.name}</ContextMenuLabel>
          <ContextMenuItem onClick={open}>
            <ExternalLink /> {t('common.openDefault')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => void revealExternalPath(target).catch(() => undefined)}>
            <FolderOpen /> {t('common.reveal')}
          </ContextMenuItem>
          {directory && (
            <ContextMenuItem
              onClick={() => {
                if (expanded) setReloadToken((value) => value + 1);
                else setExpanded(true);
              }}
            >
              <RefreshCw /> {t('common.refresh')}
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => void writeClipboardText(child.absolutePath)}>
            <Copy /> {t('common.copyPath')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {directory && expanded && (
        <ExternalDirChildren key={reloadToken} identity={target} depth={depth + 1} />
      )}
    </div>
  );
}
