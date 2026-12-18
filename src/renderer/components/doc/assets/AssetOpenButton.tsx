import { ExternalLink, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AssetHint } from './AssetHint';
import type { AssetRow } from './model';

/** For ordinary files the entire target is the open button. Other items have
 *  a separate system action alongside the in-app action. */
export function AssetOpenButton({ row, busy, onOpen }: {
  row: AssetRow;
  busy: boolean;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const label = row.executable ? t('assets.run') : t('common.openDefault');
  const content = row.executable ? <><Play />{label}</> : <>
    <ExternalLink />
    <span className="asset-launch-full">{label}</span>
    <span className="asset-launch-short">{t('assets.openShort')}</span>
  </>;
  if (!onOpen) return <span className="asset-launch">{content}</span>;
  const shortcut = window.api.platform === 'darwin' ? '⌘+Enter' : 'Ctrl+Enter';
  return <AssetHint text={`${label}  ·  ${shortcut}`}>
    <button type="button" className="asset-launch" data-action={row.executable ? 'run' : 'open-default'}
      disabled={busy} aria-label={`${label} · ${row.title}`} onClick={onOpen}>
      {content}
    </button>
  </AssetHint>;
}
