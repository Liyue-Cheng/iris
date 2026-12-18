import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown, CircleAlert, FilePlus2, FolderOpen, FolderPlus, FolderUp, LayoutGrid, List, Package, Paperclip,
  Plus, Upload,
} from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@renderer/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';
import type { AssetInventory } from '@shared/types';
import { assetCounts } from '@renderer/lib/use-asset-count';
import type { AssetActions } from './useAssetActions';
import type { AssetBrowser } from './useAssetBrowser';
import { AssetHint } from './AssetHint';

export function AssetTools({ browser, actions, inventory }: {
  browser: AssetBrowser; actions: AssetActions; inventory: AssetInventory | null;
}) {
  const { t } = useTranslation();
  const { tab, grid, update, switchTab, showResources } = browser;
  const counts = inventory ? assetCounts(inventory) : null;
  const isArtifacts = tab === 'artifacts';
  const layout = grid ? t('assets.list') : t('assets.grid');
  return <div className="asset-tools">
    <div role="tablist" aria-label={t('assets.related')} className="asset-tabs">
      {(['artifacts', 'resources'] as const).map(key => {
        const Icon = key === 'artifacts' ? Package : Paperclip;
        const errors = key === 'artifacts' ? counts?.artifactErrors : counts?.resourceErrors;
        return <button type="button" role="tab" key={key} id={`asset-tab-${key}`} data-tab={key}
          aria-controls={`asset-panel-${key}`} aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
          onClick={() => switchTab(key)} onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 'artifacts' : event.key === 'End' ? 'resources' :
              isArtifacts ? 'resources' : 'artifacts';
            switchTab(next);
            event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
          }}>
          <Icon />{t(`assets.${key}`)}<span className="asset-count">{counts?.[key] ?? '–'}</span>
          {!!errors &&
            <AssetHint text={t('assets.errorCount', { count: errors })}>
              <span className="asset-warning">
                <CircleAlert /><span className="sr-only">{t('assets.errorCount', { count: errors })}</span>
              </span>
            </AssetHint>}
        </button>;
      })}
    </div>
    <AssetHint text={layout}>
      <button type="button" className="asset-tool" aria-label={layout}
        data-action="layout" onClick={() => update({ grid: !grid })}>{grid ? <List /> : <LayoutGrid />}</button>
    </AssetHint>
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger className="asset-primary" disabled={!inventory || actions.busy} data-action="add">
        <Plus /><span>{isArtifacts ? t('assets.add') : t('assets.import')}</span><ChevronDown />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="asset-menu" align="end" collisionPadding={10}>
        {isArtifacts ? <>
          <DropdownMenuItem data-action="register-file" onSelect={() => actions.register('file')}>
            <FilePlus2 />{t('assets.file')}
          </DropdownMenuItem>
          <DropdownMenuItem data-action="register-directory" onSelect={() => actions.register('directory')}>
            <FolderPlus />{t('assets.folder')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => showResources(true)}>
            <Paperclip />{t('assets.chooseResource')}
          </DropdownMenuItem>
        </> : <>
          <DropdownMenuItem onSelect={() => actions.input.current?.click()}>
            <Upload />{t('assets.importFile')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={actions.importFolder}><FolderUp />{t('editor.importFolder')}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => actions.setPrompt({ kind: 'newFolder' })}>
            <FolderPlus />{t('editor.newFolder')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!inventory?.directoryExists} onSelect={actions.openDirectory}>
            <FolderOpen />{t('assets.openDirectory')}
          </DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

export function AssetPrompt({ actions }: { actions: AssetActions }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const { prompt, busy, notice } = actions;
  if (!prompt) return null;
  const create = prompt.kind === 'newFolder';
  const repair = prompt.kind === 'repair';
  return <Dialog open onOpenChange={open => {
    if (!open && !busy) { actions.setPrompt(null); actions.setNotice(null); }
  }}>
    <DialogContent className="asset-prompt" aria-describedby={undefined}>
      <DialogTitle className="text-base">
        {create ? t('editor.newFolder') : repair ? t('assets.repairTitle') : t('assets.confirmRun')}
      </DialogTitle>
      <form onSubmit={event => { event.preventDefault(); actions.confirm(name.trim()); }}>
        {create ? <input autoFocus type="text" value={name} placeholder={t('assets.newFolder')}
          aria-label={t('assets.newFolder')} onChange={event => setName(event.target.value)} />
          : repair ? <>
            <span>{t('assets.repairHint')}</span>
            <label>{t('assets.old')}</label><code>{prompt.row.registration}</code>
            <label>{t('assets.replacement')}</label>
            {prompt.target && <code>{prompt.target}</code>}
            <div className="asset-choices">
              <button disabled={busy} type="button" onClick={() => actions.replace('file')}>{t('assets.chooseFile')}</button>
              <button disabled={busy} type="button" onClick={() => actions.replace('directory')}>{t('assets.chooseFolder')}</button>
            </div>
          </> : <>
            <span>{t('assets.runHint')}</span>
            <code>{prompt.row.entry.absolutePath ?? prompt.row.entry.path}</code>
          </>}
        {notice?.error && <span className="asset-warning" role="alert">{notice.message}</span>}
        <div className="asset-confirm">
          <button type="button" disabled={busy} onClick={() => { actions.setPrompt(null); actions.setNotice(null); }}>
            {t('assets.cancel')}
          </button>
          <button type="submit" disabled={busy || (create && !name.trim()) || (repair && !prompt.target)}
            className="asset-primary">{create ? t('assets.create') : repair ? t('assets.replace') : t('assets.runNow')}</button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

export function AssetSelection({ browser, actions }: { browser: AssetBrowser; actions: AssetActions }) {
  const { t } = useTranslation();
  const { selected, rows, selectAll, registerable, removable } = browser;
  const all = selected.length > 0 && selected.length === rows.filter(row => row.registration || row.entry.exists).length;
  return <div className="asset-selection">
    <button type="button" onClick={selectAll}>{all ? t('assets.deselect') : t('assets.selectAll')}</button>
    <span>{t('assets.selected', { count: selected.length })}</span>
    {!!registerable.length && <button type="button" disabled={actions.busy}
      onClick={() => actions.edit({ kind: 'register', paths: registerable.map(row => row.entry.absolutePath ?? row.entry.path) })}>
      {t('assets.selectedAdd', { count: registerable.length })}
    </button>}
    {!!removable.length && <button type="button" disabled={actions.busy}
      onClick={() => actions.edit({ kind: 'remove', paths: removable.map(row => row.registration!) })}>
      {t('assets.selectedRemove', { count: removable.length })}
    </button>}
    <button type="button" onClick={browser.reset}>{t('assets.finish')}</button>
  </div>;
}
