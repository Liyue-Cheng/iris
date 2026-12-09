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
  Trash2,
  Upload,
} from 'lucide-react';
import type { AssetEntry, AssetInventory, AssociatedPathEntry, FsIrisChangedEvent, ProjectScope } from '@shared/types';
import { EVENTS } from '@shared/protocol';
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
  addAssociatedPath,
  ASSET_REFRESH_RETRY_MS,
  importAsset,
  listAssets,
  markdownForAsset,
  openAssociatedPath,
  pickAssociatedPath,
  removeAssociatedPath,
  revealAssociatedPath,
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
        setInventory(next);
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

  const addAssociated = async (kind: 'file' | 'directory'): Promise<void> => {
    if (mutationPending.current) return;
    const isCurrent = ownRequest();
    if (!isCurrent()) return;
    mutationPending.current = true;
    setBusy(true);
    setError(null);
    try {
      const target = await pickAssociatedPath(kind);
      if (!target || !isCurrent()) return;
      await addAssociatedPath(docPath, target);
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

  const removeAssociated = async (entry: AssociatedPathEntry): Promise<void> => {
    if (mutationPending.current) return;
    const isCurrent = ownRequest();
    if (!isCurrent()) return;
    mutationPending.current = true;
    setBusy(true);
    setError(null);
    try {
      await removeAssociatedPath(docPath, entry.path);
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
  const associated = inventory?.associated ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl gap-3 p-0">
        <DialogHeader className="border-b px-5 py-4">
          <DialogTitle className="text-base">{t('editor.assets')}</DialogTitle>
        </DialogHeader>

        <div className="flex items-center gap-2 px-5">
          <input
            ref={fileInput}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => void importFiles(event.target.files)}
          />
          <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
            {busy ? <Loader2 className="animate-spin" /> : <Upload />}
            {t('common.add')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void addAssociated('file')}>
            <File /> {t('editor.addAssociatedFile')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void addAssociated('directory')}>
            <FolderOpen /> {t('editor.addAssociatedFolder')}
          </Button>
          <IconAction label={t('common.refresh')} disabled={loading} onClick={() => void refresh()}>
            <RefreshCw className={cn(loading && 'animate-spin')} />
          </IconAction>
          <span className="ml-auto text-xs text-muted-foreground">
            {inventory ? t('editor.assetCount', { count: assets.length + associated.length }) : ''}
          </span>
        </div>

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
          ) : assets.length === 0 && associated.length === 0 ? (
            <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
              {t('editor.noAssets')}
            </div>
          ) : (
            <>
            {assets.map((asset) => (
              <AssetRow
                key={`${asset.path}:${asset.markdownUrl}`}
                docPath={docPath}
                asset={asset}
              />
            ))}
            {associated.length > 0 && (
              <>
                <div className="border-b bg-muted/30 px-5 py-2 text-xs font-medium text-muted-foreground">
                  {t('editor.associatedAssets')}
                  <span className="ml-1.5 font-normal text-muted-foreground/70">
                    · {t('editor.associatedBase')}
                  </span>
                </div>
                {associated.map((entry) => (
                  <AssociatedRow
                    key={`associated:${entry.path}`}
                    docPath={docPath}
                    entry={entry}
                    disabled={busy}
                    onRemove={() => void removeAssociated(entry)}
                  />
                ))}
              </>
            )}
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

function AssetRow({
  docPath,
  asset,
}: {
  docPath: string;
  asset: AssetEntry;
}): JSX.Element {
  const { t } = useTranslation();
  const canOpen = asset.exists && asset.path !== '';
  return (
    <div className="flex min-h-12 items-center gap-3 border-b px-5 py-2 last:border-b-0">
      {asset.kind === 'image' ? (
        <Image className="size-4 shrink-0 text-muted-foreground" />
      ) : (
        <File className="size-4 shrink-0 text-muted-foreground" />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm" aria-label={asset.name}>{asset.name}</div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span
            className={cn(!asset.exists && 'text-destructive')}
          >
            {asset.exists ? t('editor.assetReferenced') : t('editor.assetMissing')}
          </span>
          {asset.size !== null && <span>{formatBytes(asset.size)}</span>}
          {asset.referenceCount > 0 && <span>{t('editor.referenceCount', { count: asset.referenceCount })}</span>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconAction
          label={t('editor.copyMarkdown')}
          disabled={!asset.exists}
          onClick={() => void writeClipboardText(markdownForAsset(asset, docPath))}
        >
          <Copy />
        </IconAction>
        <IconAction
          label={t('common.reveal')}
          disabled={!canOpen}
          onClick={() => void revealProjectItem(asset.path)}
        >
          <FolderOpen />
        </IconAction>
        <IconAction
          label={t('common.openDefault')}
          disabled={!canOpen}
          onClick={() => void openProjectItem(asset.path)}
        >
          <ExternalLink />
        </IconAction>
      </div>
    </div>
  );
}

function AssociatedRow({
  docPath,
  entry,
  disabled,
  onRemove,
}: {
  docPath: string;
  entry: AssociatedPathEntry;
  disabled: boolean;
  onRemove: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const canOpen = entry.exists;
  return (
    <div className="flex min-h-12 items-center gap-3 border-b px-5 py-2 last:border-b-0">
      {entry.kind === 'directory' ? <FolderOpen className="size-4 shrink-0 text-muted-foreground" /> : <File className="size-4 shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1">
        <div className={cn('truncate text-sm', !entry.exists && 'text-destructive')} aria-label={entry.path}>{entry.name}</div>
        <div className="truncate text-[11px] text-muted-foreground" aria-label={entry.path}>
          {entry.exists ? t(entry.kind === 'directory' ? 'editor.associatedFolder' : 'editor.associatedFile') : t('editor.associatedMissing')}
          {' · '}{entry.path}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <IconAction label={t('common.reveal')} disabled={!canOpen} onClick={() => void revealAssociatedPath(docPath, entry.path)}>
          <FolderOpen />
        </IconAction>
        <IconAction label={t('common.openDefault')} disabled={!canOpen} onClick={() => void openAssociatedPath(docPath, entry.path)}>
          <ExternalLink />
        </IconAction>
        <IconAction label={t('editor.removeAssociated')} disabled={disabled} destructive onClick={onRemove}>
          <Trash2 />
        </IconAction>
      </div>
    </div>
  );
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
