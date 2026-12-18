/**
 * The typed header — sole owner of the frontmatter UI (the body editor
 * never sees it). Two fixed rows (E-3 布局拍板):
 *   row 1 — title · status badge · save indicator · code button. The whole
 *           header lives in the SAME column as the Crepe body — a 48rem box
 *           inside the px-2.5 scrollbar gutter — so the title's left edge AND
 *           the right-hand controls' right edge line up with the body text at
 *           every pane width. The column centers or left-hugs per
 *           behavior.editorBodyAlign (mirroring the body). The status badge
 *           sits AFTER the title. The doc path is NOT resident: it shows in a
 *           tooltip when hovering the title. No type badge (the lens already
 *           told you the type).
 * Row 1 is h-11 to line up with the left/right pane headers (三栏第一行对齐).
 *
 * `status:` is a SOFT value: the menu shows the canonical state machine for
 * the doc's type (issues seven states, reports two) PLUS a free-text input —
 * 键是硬的，值是软的. The stored value is the displayed value; the badge
 * styles come from the configurable status → style table.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  Code2,
  Eye,
  FileWarning,
  Loader2,
  Paperclip,
  PanelsTopLeft,
  Pencil,
  TriangleAlert,
} from 'lucide-react';
import type { DocType } from '@shared/types';
import { ISSUE_STATUSES, REPORT_STATUSES } from '@shared/document-status';
import { splitFrontmatter } from '@shared/markdown-utils';
import { docFormatOf, stripDocExtension } from '@shared/html-doc';
import { cn } from '@renderer/lib/utils';
import { editorStore, type EditorSession } from '@renderer/stores/editor-store';
import { usePaneStyle, useSettings } from '@renderer/stores/settings-store';
import { docHeaderSurfaceClass, dragRegionClass } from '@renderer/lib/pane-layout';
import { setDocStatus } from '@renderer/lib/issue-actions';
import { StatusBadge } from '@renderer/components/ui/status-badge';
import { Button } from '@renderer/components/ui/button';
import { CountBadge } from '@renderer/components/ui/count-badge';
import { assetCounts, useAssetInventory } from '@renderer/lib/use-asset-count';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@renderer/components/ui/tooltip';
import { AssetPanel } from './AssetPanel';

export function typeOfPath(path: string): DocType | null {
  const segments = path.split('/');
  for (let i = segments.length - 2; i >= 0; i--) {
    const s = segments[i];
    if (s === 'status' || s === 'issue' || s === 'report' || s === 'misc') return s;
  }
  return null;
}

function FieldInput({
  value,
  placeholder,
  disabled,
  onCommit,
  className,
}: {
  value: string;
  placeholder: string;
  disabled: boolean;
  onCommit: (v: string) => void;
  className?: string;
}): JSX.Element {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const commit = (): void => {
    if (draft.trim() !== value) onCommit(draft.trim());
  };

  return (
    <input
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setDraft(value);
      }}
      className={cn(
        'rounded-sm bg-transparent outline-none transition-colors hover:bg-muted/60 focus:bg-muted/60 disabled:hover:bg-transparent',
        className,
      )}
    />
  );
}

/**
 * Status editor — the badge is the trigger; the menu shows the full
 * canonical set for this doc type plus a free-value input (soft values
 * stay first-class, they just render gray until mapped in the table).
 */
function StatusEditor({
  type,
  path,
  value,
  disabled,
  interactive,
}: {
  type: DocType | null;
  path: string;
  value: string;
  disabled: boolean;
  interactive: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const options: readonly string[] = type === 'issue' ? ISSUE_STATUSES : REPORT_STATUSES;

  const set = (v: string): void => {
    const trimmed = v.trim();
    if (trimmed !== '' && trimmed !== value) {
      void setDocStatus(path, trimmed);
    }
    setDraft('');
    setOpen(false);
  };

  const badge = (
    <StatusBadge value={value === '' ? '—' : value} chevron={!disabled} />
  );
  if (disabled) return badge;

  return (
    <DropdownMenu open={interactive && open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button type="button" className="rounded-sm" aria-label={t('editor.status')}>
          {badge}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {options.map((s) => (
          <DropdownMenuItem key={s} onClick={() => set(s)}>
            <StatusBadge value={s} />
          </DropdownMenuItem>
        ))}
        <input
          value={draft}
          placeholder={t('editor.customStatus')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation(); // keep Radix typeahead out of the input
            if (e.key === 'Enter') set(draft);
          }}
          className="mx-1 my-0.5 w-36 rounded-sm bg-muted/60 px-1.5 py-0.5 text-xs outline-none"
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TypedHeader({
  session,
  onOpenInDefaultView,
  fluid = false,
  interactive = true,
}: {
  session: EditorSession;
  onOpenInDefaultView?: () => void;
  fluid?: boolean;
  interactive?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  // Columns style: the middle column has no title segment, so this row IS the
  // window's first row and drags the frameless window. Only the empty space
  // around the controls drags — the title field, the status editor and every
  // button opt out with app-region-no-drag so click-to-edit still works.
  const paneStyle = usePaneStyle();
  const drag = dragRegionClass(paneStyle);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const assetButton = useRef<HTMLButtonElement>(null);
  const assetSource = useAssetInventory(session.path, interactive);
  const counts = assetSource.inventory ? assetCounts(assetSource.inventory) : null;
  const assetLabel = counts ? [
    t('editor.assets'), t('assets.artifactCount', { count: counts.artifacts }),
    t('assets.resourceCount', { count: counts.resources }),
    ...(counts.errors ? [t('assets.errorCount', { count: counts.errors })] : []),
  ].join(' · ') : t('editor.assets');
  const type = typeOfPath(session.path);
  const title = editorStore.getFrontmatterField('title', session) ?? '';
  const status = editorStore.getFrontmatterField('status', session) ?? '';
  const html = docFormatOf(session.path) === 'html';
  // A structurally broken frontmatter block is shown, never auto-edited.
  // (HTML head metadata has no such state: a missing element is inserted.)
  const visibleFmBlock =
    session.mode === 'source' ? splitFrontmatter(session.sourceText).fmBlock : session.fmBlock;
  const fmEditable = html || (!session.headerUnrecognized && !looksBroken(visibleFmBlock));
  // Rendered view: the WYSIWYG body for Markdown, the preview for HTML.
  const rendered = html ? session.htmlPreview : session.mode === 'wysiwyg';

  // px-2.5 = the body's reserved 10px scrollbar gutter; the inner column
  // mirrors the body's reading column via the shared --editor-max-width var
  // (mx-auto centered / mr-auto left-hugged per the setting). Title left +
  // controls right then track the body text.
  const settings = useSettings();
  const bodyAlign = settings?.behavior.editorBodyAlign ?? 'center';
  const showConflict =
    session.conflict !== null && (session.movedDraft || (settings?.behavior.editorConflictPolicy ?? 'ask') === 'ask');
  const column = cn(
    'px-6',
    fluid
      ? 'w-full'
      : cn(
          'max-w-[var(--editor-max-width,48rem)]',
          bodyAlign === 'left' ? 'mr-auto' : 'mx-auto',
        ),
  );

  return (
    <div className={cn('shrink-0 px-2.5', docHeaderSurfaceClass(paneStyle))}>
      <div className={column}>
        {/* Row 1 — h-11, aligned with the left/right pane headers. In the
            columns style it is the window's first row for this column. */}
        <div className={cn('flex h-11 items-center gap-2', drag)}>
          <Tooltip>
            {/* span wrapper: FieldInput doesn't forward refs, Radix asChild needs one.
                -ml-1.5 cancels the input's px-1.5 so the title glyph is flush at the
                column's left edge (= body text), while the hover bg keeps its inset. */}
            <TooltipTrigger asChild>
              {/* The title hugs its own text (field-sizing), so a short title
                  is only as wide as its glyphs (+ a small min so an empty
                  field stays clickable). A long title grows until it meets
                  the controls and is truncated right before them; the spacer
                  below keeps a minimum gap (wider in the columns style, where
                  that gap is the window's drag region). */}
              <span className="app-region-no-drag -ml-1.5 flex min-w-0 shrink">
                <FieldInput
                  value={title}
                  placeholder={stripDocExtension(session.path.split('/').pop() ?? '')}
                  disabled={!fmEditable}
                  onCommit={(v) => void editorStore.setFrontmatterField('title', v)}
                  className="w-auto min-w-[2rem] max-w-full text-ellipsis px-1.5 text-lg font-semibold [field-sizing:content]"
                />
              </span>
            </TooltipTrigger>
            <TooltipContent>{session.path}</TooltipContent>
          </Tooltip>

          {/* Empty space between the title and the controls drags the window. */}
          <div aria-hidden="true" className={cn('h-full flex-1', drag ? 'min-w-16' : 'min-w-2')} />

          <span className="app-region-no-drag flex shrink-0">
            <StatusEditor type={type} path={session.path} value={status} disabled={!fmEditable} interactive={interactive} />
          </span>

          {!fmEditable && (
            <span className="flex shrink-0 items-center gap-1 rounded bg-destructive/15 px-1.5 py-0.5 text-xs text-destructive">
              <FileWarning className="h-3 w-3" />
              {t('editor.frontmatterBroken')}
            </span>
          )}

          {showConflict && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="flex shrink-0 items-center gap-1 rounded bg-rp-gold/20 px-1.5 py-0.5 text-xs text-[var(--rp-gold)]">
                  <TriangleAlert className="h-3 w-3" />
                  {t('editor.externallyModified')}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {t('editor.conflictDetail')}
              </TooltipContent>
            </Tooltip>
          )}

          {session.saveError && (
            <span className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-xs text-destructive">
              {t('editor.saveFailed', { error: session.saveError })}
            </span>
          )}

          {session.saving ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
          ) : session.dirty ? (
            <Tooltip>
              <TooltipTrigger asChild>
                {/* D2: pencil, not a gold dot — the gold dot collided with the
                    terminal's idle light. A monochrome glyph reads as "edited". */}
                <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipContent>{t('editor.unsaved')}</TooltipContent>
            </Tooltip>
          ) : (
            <Check className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
          )}

          {onOpenInDefaultView && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="app-region-no-drag h-6 w-6 shrink-0"
                  aria-label={t('editor.openInDefaultView')}
                  onClick={onOpenInDefaultView}
                >
                  <PanelsTopLeft className="!size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('editor.openInDefaultView')}</TooltipContent>
            </Tooltip>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="app-region-no-drag relative h-6 w-6 shrink-0"
                aria-label={assetLabel}
                ref={assetButton}
                aria-haspopup="dialog"
                aria-expanded={assetsOpen}
                onClick={() => {
                  void editorStore
                    .save('before-external-action')
                    .finally(() => {
                      if (editorStore.get()?.generation !== session.generation) return;
                      setAssetsOpen(true);
                      return assetSource.refresh();
                    });
                }}
              >
                <Paperclip className="!size-3.5" />
                <CountBadge count={counts?.badge} className={counts?.errors ? 'text-destructive' : ''} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {assetLabel}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="app-region-no-drag h-6 w-6 shrink-0"
                onClick={() => editorStore.toggleMode()}
              >
                {rendered ? (
                  <Code2 className="!size-3.5" />
                ) : (
                  <Eye className="!size-3.5" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {rendered
                ? t('editor.sourceMode')
                : html
                  ? t('editor.htmlPreviewMode')
                  : t('editor.visualMode')}
            </TooltipContent>
          </Tooltip>
        </div>

      </div>
      {interactive && <AssetPanel docPath={session.path} documentTitle={title} source={assetSource}
        trigger={assetButton} open={assetsOpen} onOpenChange={setAssetsOpen} />}
    </div>
  );
}

/** Structurally broken = has an opening fence but no closing one, or the
 *  block failed YAML earlier (we can't know here, so structure only). */
function looksBroken(fmBlock: string): boolean {
  if (fmBlock === '') return false;
  const lines = fmBlock.split(/\r?\n/);
  return !lines.slice(1).some((l) => l === '---');
}
