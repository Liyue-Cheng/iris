import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Copy,
  ExternalLink,
  File,
  FolderOpen,
  Image,
  Loader2,
  RefreshCw,
  ChevronDown, ChevronRight, Folder, FolderPlus, Link2, Unlink, FileText,
  Upload,
} from 'lucide-react';
import type { AssetFolderListing, AssetInventory, ArtifactEntry, FsIrisChangedEvent, ProjectScope } from '@shared/types';
import { EVENTS } from '@shared/protocol';
import { projectStore } from '@renderer/stores/project-store';
import { cn } from '@renderer/lib/utils';
import { Button } from '@renderer/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@renderer/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip';
import { writeClipboardText } from '@renderer/lib/clipboard';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { openProjectItem, revealProjectItem } from '@renderer/lib/shell-actions';
import { assetInventoryAffected } from '@renderer/lib/asset-invalidation';
import { subscribeProjectionReconcile } from '@renderer/lib/projection-reconcile';
import {
  addArtifactPath, createAssetFolder, listAssetFolder,
  ASSET_REFRESH_RETRY_MS,
  importAsset,
  listAssets,
  markdownForAsset,
  openArtifactPath,
  pickArtifactPath,
  removeArtifactPath,
  revealArtifactPath,
} from '@renderer/lib/asset-actions';

interface AssetPanelProps {
  docPath: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AssetPanel(props: AssetPanelProps): JSX.Element | null {
  const scope = useSyncExternalStore(projectScopeState.subscribe, projectScopeState.get);
  if (!props.open) return null;
  return <AssetPanelContent key={JSON.stringify([scope?.root, scope?.generation, props.docPath])} {...props} scope={scope} />;
}

function AssetPanelContent({
  docPath,
  open,
  onOpenChange,
  scope,
}: AssetPanelProps & { scope: ProjectScope | null }): JSX.Element {
  const { t } = useTranslation();
  const [inventory, setInventory] = useState<AssetInventory | null>(null);
  const [loading, setLoading] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [treeRevision, setTreeRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const lifetime = useRef({ active: false, epoch: 0 });
  const refreshRequest = useRef(0);
  const refreshStartedAt = useRef<number | null>(null);
  const mutationPending = useRef(false);

  useEffect(() => {
    lifetime.current.active = true;
    lifetime.current.epoch++;
    return () => {
      lifetime.current.active = false;
      lifetime.current.epoch++;
    };
  }, []);

  const ownRequest = useCallback((): (() => boolean) => {
    const epoch = lifetime.current.epoch;
    return () => lifetime.current.active && lifetime.current.epoch === epoch &&
      sameProjectScope(scope, projectScopeState.get());
  }, [scope]);

  const refresh = useCallback(async (background = false): Promise<void> => {
    const owned = ownRequest();
    // Periodic recovery must not continually supersede a slow inventory read.
    if (!owned()) return;
    if (background && refreshStartedAt.current !== null &&
      Date.now() - refreshStartedAt.current < ASSET_REFRESH_RETRY_MS) return;
    const request = ++refreshRequest.current;
    const isCurrent = (): boolean => owned() && request === refreshRequest.current;
    refreshStartedAt.current = Date.now();
    if (!background) {
      setLoading(true);
      setError(null);
    }
    try {
      const next = await listAssets(docPath);
      if (isCurrent()) {
        // Refresh children with their parent inventory. A removed manifest
        // must unmount its rows before any new folder reads are scheduled.
        setInventory(next);
        if (!background) setTreeRevision(v => v + 1);
        setError(null);
      }
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isCurrent()) {
        refreshStartedAt.current = null;
        setLoading(false);
      }
    }
  }, [docPath, ownRequest]);

  useEffect(() => {
    if (!open) return;
    const off = window.api.on<FsIrisChangedEvent>(EVENTS.FS_IRIS_CHANGED, (event) => {
      if (assetInventoryAffected(event, docPath, scope)) void refresh();
    });
    const offReconcile = subscribeProjectionReconcile(() => { void refresh(true); });
    void refresh();
    return () => {
      off();
      offReconcile();
    };
  }, [docPath, scope, open, refresh]);

  const importFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0 || mutationPending.current) return;
    const isCurrent = ownRequest();
    if (!isCurrent()) return;
    mutationPending.current = true;
    setBusy(true);
    setError(null);
    try {
      let lastMarkdown = '';
      for (const file of Array.from(files)) {
        if (!isCurrent()) return;
        const result = await importAsset(docPath, file, isCurrent);
        if (!isCurrent()) return;
        lastMarkdown = markdownForAsset(result, docPath);
      }
      if (files.length === 1 && lastMarkdown) await writeClipboardText(lastMarkdown);
      await refresh();
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isCurrent()) {
        mutationPending.current = false;
        setBusy(false);
        if (fileInput.current) fileInput.current.value = '';
      }
    }
  };

  const mutate = (action: () => Promise<void>): void => {
    if (mutationPending.current) return;
    const current = ownRequest();
    mutationPending.current = true;
    setBusy(true);
    setError(null);
    void action().then(async () => {
      if (!current()) return;
      setFolder(null);
      await refresh();
    }).catch((err: unknown) => {
      if (current()) setError(err instanceof Error ? err.message : String(err));
    }).finally(() => {
      mutationPending.current = false;
      if (current()) setBusy(false);
    });
  };

  const addArtifact = async (kind: 'file' | 'directory'): Promise<void> => {
    if (mutationPending.current) return;
    const isCurrent = ownRequest();
    if (!isCurrent()) return;
    mutationPending.current = true;
    setBusy(true);
    setError(null);
    try {
      const target = await pickArtifactPath(kind);
      if (!target || !isCurrent()) return;
      await addArtifactPath(docPath, target);
      if (isCurrent()) await refresh();
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isCurrent()) {
        mutationPending.current = false;
        setBusy(false);
      }
    }
  };

  const assets = inventory?.assets ?? [];
  const artifacts = inventory?.artifacts ?? [];
  const action = (task: Promise<unknown>): void => {
    const current = ownRequest();
    void task.catch((err: unknown) => {
      if (current()) setError(err instanceof Error ? err.message : String(err));
    });
  };
  const rowOptions = {
    docPath, busy, action, revision: treeRevision,
    onOpenDoc: (path: string) => { onOpenChange(false); action(projectStore.selectDoc(path)); },
    register: (path: string) => mutate(async () => { await addArtifactPath(docPath, path); }),
    remove: (path: string) => mutate(() => removeArtifactPath(docPath, path)),
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl gap-3 p-0">
        <DialogHeader className="border-b px-5 py-4">
          <DialogTitle className="text-base">{t('editor.assets')}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 px-5">
          <input ref={fileInput} type="file" multiple className="hidden"
            onChange={(event) => void importFiles(event.target.files)} />
          <Button size="sm" disabled={busy} onClick={() => void addArtifact('file')}>
            <Link2 /> {t('editor.addArtifactFile')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void addArtifact('directory')}>
            <Folder /> {t('editor.addArtifactFolder')}
          </Button>
          <span className="ml-auto text-xs text-muted-foreground">
            {inventory && t('editor.assetCount', { count: assets.length + artifacts.length })}
          </span>
          <IconAction label={t('common.refresh')} disabled={busy} onClick={() => {
            void refresh();
          }}><RefreshCw className={cn(loading && 'animate-spin')} /></IconAction>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-5">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
            <Upload /> {t('editor.importAsset')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy}
            onClick={() => mutate(() => createAssetFolder(docPath, '', true))}>
            <FolderOpen /> {t('editor.importFolder')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setFolder(folder === null ? '' : null)}>
            <FolderPlus /> {t('editor.newFolder')}
          </Button>
        </div>
        {folder !== null && (
          <form className="flex items-center gap-2 px-5" onSubmit={event => {
            event.preventDefault();
            if (folder.trim()) mutate(() => createAssetFolder(docPath, folder, false));
          }}>
            <input autoFocus className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
              aria-label={t('editor.newFolder')} placeholder={t('editor.newFolder')}
              value={folder} onChange={event => setFolder(event.target.value)} />
            <Button size="sm" disabled={!folder.trim() || busy} type="submit">{t('common.add')}</Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => setFolder(null)}>{t('common.cancel')}</Button>
          </form>
        )}

        {error && (
          <p className="mx-5 flex items-start gap-2 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            {error}
          </p>
        )}

        <div className="max-h-[55vh] min-h-40 overflow-y-auto border-t">
          {loading && !inventory ? (
            <div className="flex h-40 items-center justify-center">
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            </div>
          ) : assets.length === 0 && artifacts.length === 0 ? (
            <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
              {t('editor.noAssets')}
            </div>
          ) : (
            <>
              {artifacts.length > 0 && (
                <div className="border-b bg-muted/40 px-5 py-2 text-xs font-medium">
                  {t('editor.artifactsTitle')} · {artifacts.length}
                  <span className="ml-3 font-normal text-muted-foreground">{t('editor.artifactBase')}</span>
                </div>
              )}
              {artifacts.map(entry => (
                <FileRow key={`a:${entry.path}`} {...rowOptions} entry={entry} root={entry.path} artifact />
              ))}
              {assets.length > 0 && (
                <div className="border-b bg-muted/40 px-5 py-2 text-xs font-medium">
                  {t('editor.otherAssets')} · {assets.length}
                </div>
              )}
              {assets.map(asset => (
                <FileRow key={`r:${asset.path}`} {...rowOptions} root={asset.path} references={asset.referenceCount}
                  entry={{ ...asset, kind: asset.kind === 'directory' ? 'directory' : 'file',
                    origin: 'resource', projectPath: asset.path }} />
              ))}
            </>
          )}
        </div>

        <div className="flex items-center gap-3 border-t px-5 py-3">
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                {inventory?.directoryPath ?? docPath}
              </span>
            </TooltipTrigger>
            <TooltipContent>{inventory?.directoryPath ?? docPath}</TooltipContent>
          </Tooltip>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            disabled={!inventory}
            onClick={() => {
              if (inventory) void openProjectItem(inventory.directoryPath);
            }}
          >
            <FolderOpen />
            {t('editor.openAssetFolder')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface RowProps {
  docPath: string;
  entry: ArtifactEntry;
  root: string;
  references?: number;
  artifact?: boolean;
  depth?: number;
  revision: number;
  busy: boolean;
  register: (path: string) => void;
  remove: (path: string) => void;
  action: (promise: Promise<unknown>) => void;
  onOpenDoc: (path: string) => void;
}

function FileRow(props: RowProps): JSX.Element {
  const { t } = useTranslation();
  const { entry, root, docPath, depth = 0, references, action, artifact, busy, revision } = props;
  const [expanded, setExpanded] = useState(false);
  const [listing, setListing] = useState<AssetFolderListing | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const directory = entry.kind === 'directory';
  const childPath = depth ? entry.path : '';
  const local = entry.origin === 'resource';
  const image = /\.(svg|png|jpe?g|gif|webp|avif|ico)$/i.test(entry.name);
  const Icon = directory ? (expanded ? FolderOpen : Folder) : entry.origin === 'document' ? FileText : image ? Image : File;
  useEffect(() => {
    if (!expanded || !directory || !entry.exists) return;
    let live = true;
    setError('');
    void listAssetFolder({ docPath, targetPath: root, childPath }).then(next => {
      if (live) setListing(next);
    }).catch((err: unknown) => {
      if (live) setError(err instanceof Error ? err.message : String(err));
    });
    return () => { live = false; };
  }, [expanded, directory, entry.exists, root, docPath, childPath, revision, reload]);

  const open = (): void => {
    if (entry.origin === 'document' && entry.projectPath) props.onOpenDoc(entry.projectPath);
    else if (local && entry.projectPath) action(openProjectItem(entry.projectPath));
    else action(openArtifactPath(docPath, root, childPath));
  };
  const label = !entry.exists
    ? t(entry.error === 'invalid' ? 'editor.invalidArtifact' : 'editor.artifactMissing')
    : local ? t('editor.ownedResource') : entry.origin === 'document' ? t('editor.irisDoc')
      : t(directory ? 'editor.artifactFolder' : 'editor.artifactFile');
  return <>
    <div className="flex min-h-12 items-center gap-2 border-b py-1 pr-4 hover:bg-muted/25"
      style={{ paddingLeft: 14 + Math.min(depth, 12) * 16 }}>
      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" disabled={!entry.exists}
        aria-label={artifact ? entry.path : entry.name} aria-expanded={directory ? expanded : undefined}
        onClick={directory ? () => { if (expanded) setListing(null); setExpanded(v => !v); } : open}>
        <span className="size-3 shrink-0">{directory && (expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}</span>
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-sm', !entry.exists && 'text-destructive')}>{entry.name}</span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {label}{entry.size != null && ` · ${formatBytes(entry.size)}`}
            {!!references && ` · ${t('editor.referenceCount', { count: references })}`}
            {artifact && !depth && ` · ${entry.path}`}
          </span>
        </span>
      </button>
      {expanded && directory && <IconAction label={t('common.refresh')} onClick={() => setReload(v => v + 1)}><RefreshCw /></IconAction>}
      {entry.markdownUrl && <IconAction label={t('editor.copyMarkdown')} disabled={!entry.exists}
        onClick={() => action(writeClipboardText(markdownForAsset({
          name: entry.name, kind: directory ? 'directory' : image ? 'image' : 'attachment', markdownUrl: entry.markdownUrl!,
        }, docPath)))}>
        <Copy />
      </IconAction>}
      <IconAction label={t('common.reveal')} disabled={!entry.exists} onClick={() =>
        action(local && entry.projectPath ? revealProjectItem(entry.projectPath) : revealArtifactPath(docPath, root, childPath))}>
        <FolderOpen />
      </IconAction>
      <IconAction label={t('common.openDefault')} disabled={!entry.exists} onClick={open}><ExternalLink /></IconAction>
      {artifact && !depth ? (
        <IconAction label={t('editor.removeArtifact')} disabled={busy} onClick={() => props.remove(root)}><Unlink /></IconAction>
      ) : local && entry.projectPath && (
        <IconAction label={t('editor.registerArtifact')} disabled={busy || !entry.exists}
          onClick={() => props.register(entry.projectPath!)}><Link2 /></IconAction>
      )}
    </div>
    {expanded && directory && entry.exists && <div className="border-l border-border/60">
      {error ? <div className="p-2 text-xs text-destructive">{error}</div> : !listing
        ? <Loader2 className="m-2 size-4 animate-spin" /> : <>
          {listing.children.map(child => <FileRow key={child.path} {...props} depth={depth + 1} entry={child} references={0} />)}
          {!listing.total && <p className="px-12 py-2 text-xs text-muted-foreground">{t('quickAccess.emptyDir')}</p>}
          {listing.total > listing.children.length && <button onClick={open} className="px-12 py-2 text-xs text-primary">
            {t('quickAccess.moreItems', { count: listing.total - listing.children.length })}
          </button>}
        </>}
    </div>}
  </>;
}

function IconAction({
  label,
  children,
  disabled = false,
  destructive = false,
  onClick,
}: {
  label: string;
  children: ReactNode;
  disabled?: boolean;
  destructive?: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn('size-7', destructive && 'text-destructive hover:text-destructive')}
            disabled={disabled}
            aria-label={label}
            onClick={onClick}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
