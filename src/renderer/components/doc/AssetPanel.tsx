import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft, Check, ChevronRight, CircleAlert, FolderOpen, Info, Loader2, Package,
  Paperclip, RefreshCw, Search, SearchX, X,
} from 'lucide-react';
import { docFormatOf } from '@shared/html-doc';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { useAssetInventory, type AssetSource } from '@renderer/lib/use-asset-count';
import { Dialog, DialogContent, DialogTitle } from '@renderer/components/ui/dialog';
import { AssetItem } from './assets/AssetItem';
import { AssetHint } from './assets/AssetHint';
import { ImagePreview } from './assets/ImagePreview';
import { AssetTools, AssetPrompt, AssetSelection } from './assets/AssetTools';
import { useAssetBrowser, type AssetBrowser } from './assets/useAssetBrowser';
import { useAssetActions } from './assets/useAssetActions';
import './assets/asset-panel.css';

interface AssetPanelProps {
  docPath: string;
  documentTitle?: string;
  trigger?: RefObject<HTMLButtonElement>;
  source?: AssetSource;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AssetPanel(props: AssetPanelProps): JSX.Element | null {
  const scope = useSyncExternalStore(projectScopeState.subscribe, projectScopeState.get);
  if (!props.open) return null;
  const key = JSON.stringify([scope?.root, scope?.generation, props.docPath]);
  return props.source ? <Panel key={key} {...props} source={props.source} /> : <Standalone key={key} {...props} />;
}

function Standalone(props: AssetPanelProps) {
  const source = useAssetInventory(props.docPath);
  return <Panel {...props} source={source} />;
}

function Breadcrumbs({ browser }: { browser: AssetBrowser }) {
  const { t } = useTranslation();
  const { folder, go, tab } = browser;
  if (!folder) return null;
  const parts = [folder.name, ...folder.childPath.split('/').filter(Boolean)];
  const up = (i: number) => go(i < 0 ? null : { ...folder, childPath: parts.slice(1, i + 1).join('/') });
  return <nav className="asset-breadcrumbs">
    <button type="button" onClick={() => up(parts.length - 2)} aria-label={t('assets.back')}><ArrowLeft /></button>
    <button type="button" onClick={() => go(null)}>{t(`assets.${tab}`)}</button>
    {parts.map((name, i) => <Fragment key={i}>
      <ChevronRight />
      <AssetHint text={name}>
        {i === parts.length - 1 ? <span aria-current="page">{name}</span> :
          <button type="button" onClick={() => up(i)}>{name}</button>}
      </AssetHint>
    </Fragment>)}
  </nav>;
}

function Empty({ browser }: { browser: AssetBrowser }) {
  const { t } = useTranslation();
  const { folder, query, tab, update } = browser;
  const artifacts = tab === 'artifacts';
  const Icon = query ? SearchX : folder ? FolderOpen : artifacts ? Package : Paperclip;
  return <div className="asset-empty">
    <Icon />
    <strong>{query ? t('assets.noMatch') : folder ? t('assets.emptyFolder') :
      artifacts ? t('assets.emptyArtifacts') : t('assets.emptyResources')}</strong>
    {query ? <button type="button" onClick={() => update({ query: '' })}>{t('assets.clear')}</button> :
      !folder && <span>{artifacts ? t('assets.hintArtifacts') : t('assets.hintResources')}</span>}
  </div>;
}

function moveInList(event: KeyboardEvent<HTMLDivElement>, grid: boolean): void {
  if (!event.currentTarget.contains(event.target as Node)) return;
  const target = (event.target as Element).closest('.asset-row');
  if (!target || !['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.asset-target:not(:disabled)'));
  const index = items.findIndex(item => target.contains(item));
  if (index < 0) return;
  const columns = grid ? getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').length : 1;
  const delta = event.key === 'ArrowDown' ? columns : event.key === 'ArrowUp' ? -columns :
    event.key === 'ArrowLeft' ? -1 : 1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : index + delta;
  event.preventDefault();
  items[Math.min(items.length - 1, Math.max(0, next))]?.focus();
}

function Panel({ docPath, documentTitle, source, trigger, onOpenChange }: AssetPanelProps & { source: AssetSource }) {
  const { t } = useTranslation();
  const { inventory, loading, error, refresh } = source;
  const browser = useAssetBrowser(inventory);
  const navigating = useRef(false);
  const actions = useAssetActions(docPath, source, browser, () => {
    navigating.current = true;
    onOpenChange(false);
  });
  const { tab, folder, sub, grid, query, rows, images, preview, selection, ready, update } = browser;
  const { input, busy, notice, prompt, act } = actions;
  const [searching, setSearching] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const count = inventory?.artifacts.length ?? 0;
  const owned = inventory?.artifacts.filter(entry => entry.origin === 'resource').length ?? 0;
  const artifacts = tab === 'artifacts';
  const allOwned = !!owned && count === owned;
  const showOrigin = artifacts && !folder && (!allOwned || rows.some(row => row.parent !== ''));
  // Ownership notes matter while choosing what to change, or when one list mixes
  // owned copies with pointers. Otherwise the space goes back to the list.
  const footer = selection !== null ? (artifacts ? t('assets.pointers') : t('assets.owned')) :
    artifacts && owned && !allOwned ? t('assets.ownedSome', { count: owned }) : null;
  const issue = error || sub?.error;
  const openSearch = () => {
    setSearching(true);
    search.current?.select();
  };
  const clearSearch = () => {
    update({ query: '' });
    setSearching(false);
    panel.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus();
  };
  useEffect(() => { if (searching) search.current?.focus(); }, [searching]);
  useEffect(() => {
    if (preview && ready && !images.some(row => row.id === preview)) browser.setPreview(null);
  }, [images, preview, ready, browser.setPreview]);
  const titleText = documentTitle?.trim() || docPath.split('/').at(-1);
  // Size from both root lists, never the currently filtered slice. A tab change
  // or a keystroke must not move the tab strip under the pointer.
  const resources = inventory?.assets.length ?? 0;
  const slot = Math.max(336, 146 + Math.max(count * (allOwned ? 42 : 56), resources * 42),
    browser.hasGrid ? 166 + Math.ceil(Math.max(count, resources) / 3) * 219 : 0);
  const top = `clamp(5vh, 50vh - ${Math.min(800, slot) / 2}px, 22vh)`;

  return <Dialog open onOpenChange={onOpenChange}>
    <DialogContent ref={panel} aria-describedby={undefined}
      style={{ top, maxHeight: `min(800px, 95vh - ${top})` }}
      className="asset-panel flex translate-y-0 flex-col gap-0 overflow-hidden p-0"
      onOpenAutoFocus={event => {
        event.preventDefault();
        panel.current?.querySelector<HTMLButtonElement>('[aria-selected=true]')?.focus();
      }}
      onCloseAutoFocus={event => {
        if (!trigger?.current || navigating.current) return;
        event.preventDefault();
        trigger.current.focus({ preventScroll: true });
      }}
      onEscapeKeyDown={event => {
        if (prompt || preview) return;
        if (selection !== null) { event.preventDefault(); browser.reset(); }
        else if (query || searching) { event.preventDefault(); clearSearch(); }
      }}
      onKeyDown={event => {
        if (prompt || preview || !event.currentTarget.contains(event.target as Node)) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          openSearch();
        }
        if (event.target instanceof HTMLInputElement) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
          event.preventDefault();
          browser.selectAll();
        }
        if (event.key === 'Backspace' && folder) {
          event.preventDefault();
          panel.current?.querySelector<HTMLButtonElement>('.asset-breadcrumbs button')?.click();
        }
      }}>
      <input ref={input} type="file" multiple hidden onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (files.length) actions.importFiles(files);
      }} />
      <header className="asset-heading">
        <DialogTitle className="flex items-center gap-2 text-sm"><Paperclip />{t('editor.assets')}</DialogTitle>
        <AssetHint text={docPath}><span className="asset-doc">{titleText}</span></AssetHint>
        {searching || query ? <div className="asset-filter">
          <Search />
          <input ref={search} type="text" value={query} aria-label={t('assets.search')} placeholder={t('assets.search')}
            onChange={event => update({ query: event.target.value })} />
          <button type="button" onClick={clearSearch} aria-label={t('assets.clear')}><X /></button>
        </div> : <AssetHint text={t('assets.search')}>
          <button type="button" className="asset-tool" aria-label={t('assets.search')} onClick={openSearch}><Search /></button>
        </AssetHint>}
        <AssetHint text={t('assets.refresh')}>
          <button type="button" className="asset-tool" aria-label={t('assets.refresh')}
            onClick={() => { actions.setNotice(null); void refresh(); }} disabled={busy || loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />
          </button>
        </AssetHint>
      </header>
      <AssetTools browser={browser} actions={actions} inventory={inventory} />
      {folder && <Breadcrumbs browser={browser} />}
      {selection !== null && <AssetSelection browser={browser} actions={actions} />}
      <div role="tabpanel" id={`asset-panel-${tab}`} aria-labelledby={`asset-tab-${tab}`}
        ref={browser.scroller} onScroll={browser.rememberScroll} className="asset-scroll">
        {issue ? <div className="asset-empty" role="alert">
          <CircleAlert /><span>{issue}</span><button type="button" onClick={() => void refresh()}>{t('assets.retry')}</button>
        </div> : !ready ? <div className="asset-empty"><Loader2 className="animate-spin" />{t('assets.loading')}</div> :
          !rows.length ? <Empty browser={browser} /> :
            <div role="list" className="asset-items" data-grid={grid} data-detail={showOrigin}
              onKeyDown={event => moveInList(event, grid)}>
              {rows.map(row => <AssetItem key={row.id} row={row} showOrigin={showOrigin}
                showRegistration={!!folder || !artifacts} busy={busy} act={act} onSelect={browser.select}
                selected={selection?.has(row.id) ?? null} />)}
            </div>}
        {sub?.listing && sub.listing.total > sub.listing.children.length && <div className="asset-limited">
          {t('assets.limited', { shown: sub.listing.children.length, total: sub.listing.total })}
        </div>}
      </div>
      <footer className="asset-footer" aria-live="polite"
        data-empty={!busy && !(notice && !prompt) && !browser.lostFolder && !footer}>
        {busy ? <><Loader2 className="animate-spin" />{t('assets.working')}</> :
          notice && !prompt ? <>
            {notice.error ? <CircleAlert className="asset-warning" /> : <Check />}
            <span className={notice.error ? 'asset-warning' : ''}>{notice.message}</span>
            {notice.reveal && <button type="button" onClick={() => act(notice.reveal!, 'reveal')}>
              {t('assets.reveal')}
            </button>}
            {notice.undo && <button type="button" onClick={() => actions.edit({ kind: 'undo', token: notice.undo! })}>
              {t('assets.undo')}
            </button>}
            {notice.link && <button type="button" onClick={() => actions.copy(notice.link!)}>
              {docFormatOf(docPath) === 'html' ? t('assets.copyHTML') : t('editor.copyMarkdown')}
            </button>}
            <button type="button" aria-label={t('assets.dismiss')} onClick={() => actions.setNotice(null)}><X /></button>
          </> : browser.lostFolder ? <>
            <Info /><span>{t('assets.removedFolder')}</span>
            <button type="button" onClick={() => browser.setLostFolder(false)} aria-label={t('assets.dismiss')}><X /></button>
          </> : footer && <><Info /><span>{footer}</span></>}
      </footer>
      {prompt && <AssetPrompt actions={actions} />}
      {preview && <ImagePreview images={images} id={preview} busy={busy}
        error={notice?.error ? notice.message : null}
        onChange={id => { if (notice?.error) actions.setNotice(null); browser.setPreview(id); }}
        onOpen={row => act(row, 'open')} onReveal={row => act(row, 'reveal')} />}
    </DialogContent>
  </Dialog>;
}
