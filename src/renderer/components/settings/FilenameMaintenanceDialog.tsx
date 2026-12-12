import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleCheck, FilePenLine } from 'lucide-react';
import type { ProjectScope } from '@shared/types';
import { filenameBase, isAlignedFilename, type FilenamePreview, type FilenameApplyResult } from '@shared/filename-maintenance';
import { projectStore, useProject } from '@renderer/stores/project-store';
import { editorStore } from '@renderer/stores/editor-store';
import { pipeline } from '@renderer/cpu';
import { Button } from '@renderer/components/ui/button';
import { Checkbox } from '@renderer/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@renderer/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip';
import { PanelHeader, SettingGroup } from './primitives';

interface Request { scope: ProjectScope }
let request: Request | null = null;
const subs = new Set<() => void>();
const emit = (): void => subs.forEach((cb) => cb());
const subscribe = (cb: () => void): (() => void) => { subs.add(cb); return () => { subs.delete(cb); }; };

export function openFilenameMaintenance(): void {
  const scope = projectStore.actionScope();
  if (!scope) return;
  request = { scope };
  emit();
}

export function useCanMaintainFilenames(): boolean {
  const { phase, scan } = useProject();
  return phase === 'ready' && !!scan?.workspaces.some((workspace) => workspace.docs.some((doc) =>
    !!doc.title?.trim() && !isAlignedFilename(doc.path, filenameBase(doc.path, doc.title).base)));
}

export function FilenameMaintenanceButton(): JSX.Element {
  const { t } = useTranslation();
  const enabled = useCanMaintainFilenames();
  return <Tooltip>
    <TooltipTrigger asChild>
      <span><Button variant="ghost" size="icon" disabled={!enabled} onClick={openFilenameMaintenance}
        aria-label={t('maintenance.title')}><FilePenLine /></Button></span>
    </TooltipTrigger>
    <TooltipContent>{t('maintenance.title')}</TooltipContent>
  </Tooltip>;
}

export function MaintenancePanel(): JSX.Element {
  const { t } = useTranslation();
  const enabled = useCanMaintainFilenames();
  return (
    <>
      <PanelHeader heading={t('maintenance.category')} />
      <SettingGroup>
        <div className="flex items-start gap-4 p-5">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <FilePenLine className="size-5" />
          </span>
          <div>
            <h3 className="text-sm font-semibold">{t('maintenance.title')}</h3>
            <p className="mt-1 text-[13px] leading-relaxed text-foreground/65">{t('maintenance.description')}</p>
            {enabled
              ? <Button size="sm" className="mt-4" onClick={openFilenameMaintenance}>{t('maintenance.preview')}</Button>
              : <p className="mt-4 flex items-center gap-2 text-[13px]">
                  <CircleCheck className="size-4 text-rp-pine" />
                  {t('maintenance.empty')}
                </p>}
          </div>
        </div>
      </SettingGroup>
    </>
  );
}

export function FilenameMaintenanceDialog(): JSX.Element | null {
  const current = useSyncExternalStore(subscribe, () => request);
  const { scope } = useProject();
  useEffect(() => {
    if (current && !projectStore.isActionCurrent(current.scope)) { request = null; emit(); }
  }, [current, scope]);
  return current ? <MaintenanceContent key={`${current.scope.root}:${current.scope.generation}`} current={current} /> : null;
}

function MaintenanceContent({ current }: { current: Request }): JSX.Element {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<FilenamePreview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(true);
  const [settlingVersion, setSettlingVersion] = useState<number | null>(null);
  const [showWorking, setShowWorking] = useState(false);
  const [previewValid, setPreviewValid] = useState(false);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FilenameApplyResult | null>(null);
  const active = useRef(true);
  const busyRef = useRef(false);
  const previewRef = useRef<FilenamePreview | null>(null);
  const revision = useRef(0);
  const verifiedRevision = useRef(-1);
  const { scope } = current;
  const isCurrent = (): boolean => active.current && request === current && projectStore.isActionCurrent(scope);

  async function refresh(selection?: string[]): Promise<void> {
    if (busyRef.current || !isCurrent() || (selection !== undefined && (!previewRef.current || refreshRequired))) return;
    busyRef.current = true;
    const version = ++revision.current;
    const isLatest = (): boolean => isCurrent() && version === revision.current;
    let waitForPaint = false;
    setBusy(true);
    setPreviewValid(false);
    setError(null);
    try {
      if (selection === undefined && !(await editorStore.flushBeforeSwitch('view-switch'))) return;
      if (!isLatest()) return;
      let next = await pipeline.dispatch('filenames.preview', {
        expectedScope: scope,
        ...(selection !== undefined ? { id: previewRef.current!.id, selected: selection } : {}),
      }) as FilenamePreview;
      if (!isLatest()) return;
      const eligible = next.proposals.filter((p) => !p.reason).map((p) => p.from);
      const nextSelected = selection ?? (previewRef.current && !result
        ? eligible.filter((path) => selected.includes(path)) : eligible);
      // A fresh scan defaults to all candidates on the server. Recompute the
      // retained subset before showing a verified preview; new rows stay unchecked.
      if (selection === undefined && nextSelected.length !== eligible.length) {
        next = await pipeline.dispatch('filenames.preview', {
          expectedScope: scope, id: next.id, selected: nextSelected,
        }) as FilenamePreview;
        if (!isLatest()) return;
      }
      previewRef.current = next;
      setPreview(next);
      setSelected(nextSelected);
      verifiedRevision.current = version;
      setPreviewValid(true);
      setRefreshRequired(false);
      setResult(null);
      if (selection !== undefined) {
        // Commit the new check/dash while every box is still disabled. The
        // layout effect below releases the lock only after that state paints.
        waitForPaint = true;
        setSettlingVersion(version);
      }
    } catch (err) {
      if (isLatest()) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isLatest() && !waitForPaint) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  useLayoutEffect(() => {
    if (settlingVersion === null) return;
    let frame: number | null = null;
    const release = (): void => {
      if (!isCurrent() || settlingVersion !== revision.current) return;
      busyRef.current = false;
      setBusy(false);
      setSettlingVersion(null);
    };
    // Hidden/minimized windows may suspend rAF. There is no visible transition
    // to stage there, so do not leave the dialog permanently locked.
    const onVisibilityChange = (): void => { if (document.hidden) release(); };
    if (document.hidden) {
      release();
    } else {
      // One rAF runs before paint; the second leaves a painted disabled frame
      // with the new selection between the commit and restoring interaction.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(release); });
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [settlingVersion]);

  useEffect(() => {
    active.current = true;
    busyRef.current = false;
    void refresh();
    return () => {
      active.current = false;
      revision.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!busy) { setShowWorking(false); return; }
    const timer = setTimeout(() => setShowWorking(true), 200);
    return () => clearTimeout(timer);
  }, [busy]);

  async function run(): Promise<void> {
    if (!preview || busyRef.current || !selected.length || !previewValid || verifiedRevision.current !== revision.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    let op: string | null = null;
    try {
      if (!(await editorStore.flushBeforeSwitch('view-switch')) || !isCurrent()) return;
      const paths = new Set(selected);
      op = projectStore.beginMoveTransaction(scope, (path) => paths.has(path));
      const receipt = await pipeline.dispatch('filenames.apply', {
        id: preview.id, selected, expectedScope: scope,
      }) as FilenameApplyResult;
      await projectStore.followMovedDocs(scope, receipt.moves);
      projectStore.settleOp(op, 'success');
      op = null;
      if (isCurrent()) { setResult(receipt); setSelected([]); }
    } catch (err) {
      if (op) projectStore.settleOp(op, 'failure');
      if (isCurrent()) {
        setError(err instanceof Error ? err.message : String(err));
        setPreviewValid(false);
        setRefreshRequired(true);
      }
    } finally { if (isCurrent()) { busyRef.current = false; setBusy(false); } }
  }

  const close = (): void => { if (!busyRef.current) { request = null; emit(); } };
  const candidates = preview?.proposals.filter((p) => !p.reason) ?? [];
  const skipped = result?.skipped ?? preview?.proposals.filter((p) => !!p.reason).map((p) => ({ path: p.from, reason: p.reason! })) ?? [];
  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className="max-w-5xl [scrollbar-gutter:stable]" aria-busy={busy}
      onEscapeKeyDown={(e) => { if (busy) e.preventDefault(); }}
      onPointerDownOutside={(e) => { if (busy) e.preventDefault(); }}>
      <DialogHeader>
        <DialogTitle>{t('maintenance.title')}</DialogTitle>
        <DialogDescription>{t('maintenance.description')}</DialogDescription>
      </DialogHeader>
      {preview?.git === 'dirty' && <p className="text-sm text-amber-600">{t('maintenance.dirty')}</p>}
      {preview?.git === 'unavailable' && <p className="text-sm text-muted-foreground">{t('maintenance.noGit')}</p>}
      <div className="flex h-5 items-center text-sm" aria-live="polite">
        {error
          ? <p role="alert" className="truncate text-destructive">{error}</p>
          : showWorking
            ? <p role="status" className="text-muted-foreground">{t('maintenance.working')}</p>
            : null}
      </div>
      {result ? <p role="status">{t('maintenance.result', {
        renamed: result.moves.length, references: result.rewrittenReferences, files: result.rewrittenFiles, skipped: result.skipped.length,
      })}</p> : preview && <>
        {candidates.length === 0 ? <p>{t('maintenance.empty')}</p> : <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b">
              <th className="p-2"><Checkbox aria-label={t('maintenance.selectAll')} disabled={busy || refreshRequired}
                checked={selected.length === 0 ? false : selected.length === candidates.length ? true : 'indeterminate'}
                onCheckedChange={(checked) => void refresh(checked ? candidates.map((p) => p.from) : [])} /></th>
              <th className="p-2">{t('maintenance.oldName')}</th><th className="p-2">{t('project.title')}</th>
              <th className="p-2">{t('maintenance.newName')}</th><th className="p-2">{t('maintenance.references')}</th>
            </tr></thead>
            <tbody>{candidates.map((p) => <tr key={p.from} className="border-b align-top">
              <td className="p-2"><Checkbox aria-label={p.from} checked={selected.includes(p.from)} disabled={busy || refreshRequired}
                onCheckedChange={(checked) => void refresh(checked ? [...selected, p.from] : selected.filter((path) => path !== p.from))} /></td>
              <td className="max-w-xs break-all p-2">{p.from}</td><td className="max-w-48 break-words p-2">{p.title}</td>
              <td className="max-w-xs break-all p-2">{p.to}
                {(p.conflict || p.fallback) && <p className="mt-1 text-amber-600">{p.conflict && t('maintenance.conflict')} {p.fallback && t('maintenance.fallback')}</p>}
              </td><td className="p-2">{p.references}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {/* Keep the summary (including zero) in the grid when selection changes. */}
        <details className="text-xs">
          <summary className="cursor-pointer">{t('maintenance.affected', { count: preview.files.length })}</summary>
          <div className="mt-2 space-y-3">{preview.files.map((file) => <details key={file.from}>
            <summary className="cursor-pointer break-all">{file.from}{file.to !== file.from && ` → ${file.to}`} ({file.references.length})</summary>
            <ul className="mt-2 space-y-1 pl-4">{file.references.map((ref) => <li key={ref.start} className="break-all">
              <del className="text-destructive">{ref.before}</del> → <ins className="text-primary">{ref.after}</ins>
            </li>)}</ul>
          </details>)}</div>
        </details>
      </>}
      {skipped.length > 0 && <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{t('maintenance.skipped', { count: skipped.length })}</summary>
        <ul className="mt-2 space-y-1">{skipped.map((item) => <li key={item.path} className="break-all">{item.path} — {t(`maintenance.reasons.${item.reason}`)}</li>)}</ul>
      </details>}
      {!!preview?.unscanned.length && <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{t('maintenance.unscanned', { count: preview.unscanned.length })}</summary>
        <p className="my-2">{t('maintenance.scope')}</p>
        <ul>{preview.unscanned.map((path) => <li key={path} className="break-all">{path}</li>)}</ul>
      </details>}
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={close}>{t('common.close')}</Button>
        <Button variant="secondary" disabled={busy} onClick={() => void refresh()}>{t('maintenance.refresh')}</Button>
        {!result && <Button disabled={busy || !preview || !selected.length || !previewValid} onClick={() => void run()}>{t('maintenance.apply', { count: selected.length })}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
