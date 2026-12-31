import { ExternalLink, FolderOpen, Play, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AssetHint } from './AssetHint';
import type { AssetRow, SystemAction } from './model';

const icons = { open: ExternalLink, openFolder: FolderOpen, run: Play, repair: Wrench } as const;

/** One fixed slot per item with one consistent look. The visible label stays
 *  short; the tooltip and accessible name carry the complete description. */
export function AssetOpenButton({ row, kind, busy, onClick, full = false }: {
  row: AssetRow;
  kind: SystemAction;
  busy: boolean;
  onClick: () => void;
  /** The image viewer has room and no neighbouring cue, so it spells out the action. */
  full?: boolean;
}) {
  const { t } = useTranslation();
  const Icon = icons[kind];
  const label = kind === 'open' ? (full ? t('common.openDefault') : t('assets.openShort')) :
    kind === 'openFolder' ? t('assets.openFolder') : t(`assets.${kind}`);
  const short = kind === 'run' || kind === 'repair' ? label : t('assets.openShort');
  const hint = kind === 'open' ? t('common.openDefault') : kind === 'openFolder' ? t('assets.openFolderHint') :
    kind === 'run' ? t('assets.runShortHint') : t('assets.repairTitle');
  const shortcut = window.api.platform === 'darwin' ? '⌘+Enter' : 'Ctrl+Enter';
  return <AssetHint text={kind === 'repair' ? hint : `${hint}  ·  ${shortcut}`}>
    <button type="button" className="asset-launch" data-kind={kind}
      data-action={kind === 'open' || kind === 'openFolder' ? 'open-default' : kind}
      disabled={busy} aria-label={`${hint} · ${row.title}`} onClick={onClick}>
      <Icon />
      <span className="asset-launch-full">{label}</span>
      <span className="asset-launch-short">{short}</span>
    </button>
  </AssetHint>;
}
