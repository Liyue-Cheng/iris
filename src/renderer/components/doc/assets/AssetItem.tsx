import { useId, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen, ChevronRight, CircleAlert, Copy, Ellipsis, Eye, ExternalLink, File, FileArchive, FileCode2, FileText,
  Folder, FolderSearch, Link2, Package, PackageMinus, PackagePlus, ScanText,
  Square, SquareCheck, SquareCheckBig, Wrench,
} from 'lucide-react';
import { docFormatOf } from '@shared/html-doc';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';
import { AssetImage } from './ImagePreview';
import { AssetHint } from './AssetHint';
import { AssetOpenButton } from './AssetOpenButton';
import { type AssetRow, formatBytes, primaryAction, systemAction } from './model';

export type RowAction = ReturnType<typeof primaryAction> | 'copyPath' | 'copyLink' | 'register' | 'remove' | 'select';
export type ActOnRow = (row: AssetRow, action: RowAction, offset?: number) => void;

function Icon({ row }: { row: AssetRow }) {
  const { entry } = row;
  if (row.image) return <AssetImage row={row} />;
  const Icon = entry.kind === 'directory' ? Folder : row.executable ? Package :
    /\.(zip|tar|gz|rar|7z|xz)$/i.test(entry.name) ? FileArchive :
    /\.(html?|json|css|xml|tsx?|jsx?|py)$/i.test(entry.name) ? FileCode2 :
    /\.(md|pdf|txt|docx?|csv)$/i.test(entry.name) ? FileText : File;
  const tone = !entry.exists ? 'danger' : entry.kind === 'directory' ? 'folder' :
    row.executable ? 'package' : 'file';
  return <span className={`asset-icon asset-${tone}`}><Icon /></span>;
}

/** Shown beside the name on hover or focus, so clicking the name is predictable
 *  without a separate column of text actions. */
const cues = {
  preview: Eye, enter: ChevronRight, view: BookOpen, reveal: FolderSearch,
  open: ExternalLink, repair: Wrench, jump: ScanText, unavailable: null,
} as const;

function MoreMenu({ row, act, busy }: { row: AssetRow; act: ActOnRow; busy: boolean }) {
  const { t } = useTranslation();
  const { entry, references, registration } = row;
  const copy = docFormatOf(row.request.docPath) === 'html' ? t('assets.copyHTML') : t('editor.copyMarkdown');
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger className="asset-tool asset-more" disabled={busy} aria-label={t('assets.more', { title: row.title })}>
      <Ellipsis />
    </DropdownMenuTrigger>
    <DropdownMenuContent className="asset-menu" align="end" collisionPadding={10}>
      {entry.exists && entry.origin === 'document' && <DropdownMenuItem data-action="open-default"
        onSelect={() => act(row, 'open')}>
        <ExternalLink />{t('common.openDefault')}
      </DropdownMenuItem>}
      {entry.exists && <DropdownMenuItem onSelect={() => act(row, 'reveal')}>
        <FolderSearch />{t('assets.reveal')}
      </DropdownMenuItem>}
      {!entry.exists && registration && <DropdownMenuItem onSelect={() => act(row, 'repair')}>
        <Wrench />{t('assets.repair')}
      </DropdownMenuItem>}
      <DropdownMenuItem onSelect={() => act(row, 'copyPath')}>
        <Copy />{entry.absolutePath ? t('assets.copyPath') : t('assets.copyStored')}
      </DropdownMenuItem>
      {entry.markdownUrl && entry.exists && <DropdownMenuItem onSelect={() => act(row, 'copyLink')}>
        <Link2 />{copy}
      </DropdownMenuItem>}
      {references.length === 1 && <DropdownMenuItem onSelect={() => act(row, 'jump', references[0])}>
        <ScanText />{t('assets.jump')}
      </DropdownMenuItem>}
      {references.length > 1 && <DropdownMenuSub>
        <DropdownMenuSubTrigger><ScanText />{t('assets.jump')}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="asset-menu">
          {references.map((offset, i) => <DropdownMenuItem key={offset} onSelect={() => act(row, 'jump', offset)}>
            {t('assets.jumpAt', { index: i + 1 })}
          </DropdownMenuItem>)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>}
      {(entry.exists || registration) && <>
        <DropdownMenuSeparator />
        {registration ? <DropdownMenuItem data-action="remove" onSelect={() => act(row, 'remove')}>
          <PackageMinus />{t('assets.remove')}
        </DropdownMenuItem> : <DropdownMenuItem data-action="register" onSelect={() => act(row, 'register')}>
          <PackagePlus />{t('assets.register')}
        </DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => act(row, 'select')}><SquareCheckBig />{t('assets.select')}</DropdownMenuItem>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function AssetItem({ row, showRegistration, showOrigin, selected, busy, act, onSelect }: {
  row: AssetRow;
  showRegistration: boolean;
  showOrigin: boolean;
  selected: boolean | null;
  busy: boolean;
  act: ActOnRow;
  onSelect: (row: AssetRow, range: boolean) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const { entry, references, registration } = row;
  const nameId = useId();
  const action = primaryAction(row);
  const system = systemAction(row);
  const label = action === 'open' ? t('common.openDefault') : t(`assets.${action}`);
  const Cue = cues[action];
  const parent = row.document ? [
    row.document.workspace ?? t('assets.defaultWorkspace'), t(`assets.types.${row.document.type}`), row.document.section,
  ].filter(Boolean).join(' / ') : row.parent;
  const meta = [
    showOrigin && entry.origin && t(`assets.${entry.origin}`),
    showOrigin && parent,
    references.length > 0 && t('assets.references', { count: references.length }),
  ].filter(Boolean).join(' · ');
  const status = !entry.exists ? t(`assets.${entry.error ?? 'missing'}`) :
    showRegistration && registration ? t('assets.registered') : null;
  const details = [label, row.title, entry.absolutePath ?? entry.path, meta, status, formatBytes(entry.size)]
    .filter(Boolean).join('\n');
  const activate = (event: MouseEvent<HTMLButtonElement>) => {
    if (selected !== null || event.metaKey || event.ctrlKey || event.shiftKey) onSelect(row, event.shiftKey);
    else act(row, action, references[0]);
  };
  const normal = selected === null;
  const canOpen = normal && entry.exists;
  return <div className="asset-row" role="listitem" data-selected={selected} data-error={!entry.exists}
    data-primary={action} data-system={system ?? undefined}>
    <AssetHint text={details}>
      <button type="button" className="asset-target" aria-label={entry.path} aria-labelledby={nameId}
        aria-keyshortcuts={canOpen ? 'Control+Enter Meta+Enter' : undefined}
        onKeyDown={event => {
          if (!canOpen || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) act(row, 'open');
        }}
        aria-description={[meta, status, normal ? label : t('assets.select')].filter(Boolean).join(' · ')}
        disabled={busy || (normal ? action === 'unavailable' : !entry.exists && !registration)}
        aria-pressed={selected ?? undefined} onClick={activate}>
        {!normal && <span className="asset-checkbox">{selected ? <SquareCheck /> : <Square />}</span>}
        <Icon row={row} />
        <span className="asset-text">
          <span className="asset-title">
            <span className="asset-name" id={nameId} dir="auto">{row.title}</span>
            {normal && Cue && <Cue className="asset-cue" aria-hidden />}
          </span>
          {meta && <span className="asset-meta">{meta}</span>}
        </span>
        <span className="asset-stats">
          {status && <span className={entry.exists ? 'asset-tag' : 'asset-tag asset-danger'}>
            {entry.exists ? <Package /> : <CircleAlert />}{status}
          </span>}
          {entry.exists && entry.size !== null && <span className="asset-size">{formatBytes(entry.size)}</span>}
        </span>
      </button>
    </AssetHint>
    {normal && (system ? <AssetOpenButton row={row} kind={system} busy={busy}
      onClick={() => act(row, system === 'repair' ? 'repair' : 'open')} /> :
      <span className="asset-launch asset-launch-empty" aria-hidden />)}
    {normal && <MoreMenu row={row} act={act} busy={busy} />}
  </div>;
}
