import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CHANNELS } from '@shared/protocol';
import { isDownloadFailure } from '@shared/app-update';
import { Button } from '@renderer/components/ui/button';
import { useUpdateState } from '@renderer/stores/update-store';
import { useSettings } from '@renderer/stores/settings-store';
import { Notice, SettingGroup, SettingRow, ToggleSwitch, updateSettings } from './primitives';

function formatSize(bytes: number | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(1)} MB`;
}

function relativeTime(timestamp: number, locale: string): string {
  const seconds = Math.round((timestamp - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (abs < 60) return format.format(seconds, 'second');
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86_400), 'day');
}

/**
 * Update panel: one state, one primary action.
 *
 * The panel never offers two ways to do the same thing at once — "download"
 * and "retry" are separate verbs, and a failure only shows the retry that
 * matches the step that failed.
 */
export function UpdatePanel(): JSX.Element {
  const { t, i18n } = useTranslation();
  const state = useUpdateState();
  const settings = useSettings();
  const [error, setError] = useState<string | null>(null);

  const run = (channel: string): void => {
    setError(null);
    void window.api.invoke(channel).catch(() => setError(t('updates.actionError')));
  };
  const openReleases = (): void => {
    setError(null);
    void window.api
      .invoke(CHANNELS.APP_OPEN_EXTERNAL_LINK, { id: 'releases' })
      .catch(() => setError(t('updates.actionError')));
  };
  const setBackground = (checked: boolean): void => {
    setError(null);
    void updateSettings({ behavior: { autoCheckUpdates: checked } }, setError)
      .catch(() => setError(t('updates.actionError')));
  };

  const mode = state?.mode;
  const phase = state?.phase;
  const busy = phase === 'checking' || phase === 'downloading' || phase === 'installing';
  const downloadFailed = phase === 'error' && isDownloadFailure(state?.error);
  const sourceMissing = phase === 'error' && state?.error === 'sourceMissing';

  const status = !state
    ? t('updates.loadError')
    : mode === 'disabled'
      ? t('updates.disabled')
      : state.error || phase === 'error'
        ? t(`updates.errors.${state.error ?? 'unknown'}`)
        : t(`updates.${phase}`, { version: state.version });

  const percent = Math.round(state?.percent ?? 0);
  const size = formatSize(state?.total);
  const transferred = formatSize(state?.transferred);
  const speed = formatSize(state?.bytesPerSecond);
  const transfer = transferred && size ? `${transferred} / ${size}` : size;
  const detail = [transfer, speed ? `${speed}/s` : null].filter(Boolean).join(' · ');

  const primary: JSX.Element | null = (() => {
    if (!state || busy || mode === 'disabled') return null;
    if (phase === 'downloaded') {
      return <Button size="sm" onClick={() => run(CHANNELS.APP_UPDATE_INSTALL)}>{t('updates.install')}</Button>;
    }
    if (mode === 'manual') {
      return phase === 'available'
        ? <Button size="sm" onClick={openReleases}>{t('updates.openDownloadPage')}</Button>
        : <Button size="sm" onClick={() => run(CHANNELS.APP_UPDATE_CHECK)}>
          {phase === 'error' ? t('updates.retryCheck') : t('updates.check')}
        </Button>;
    }
    if (phase === 'available') {
      return <Button size="sm" onClick={() => run(CHANNELS.APP_UPDATE_DOWNLOAD)}>{t('updates.download')}</Button>;
    }
    if (downloadFailed) {
      return <Button size="sm" onClick={() => run(CHANNELS.APP_UPDATE_DOWNLOAD)}>{t('updates.retryDownload')}</Button>;
    }
    if (sourceMissing) {
      return <Button size="sm" onClick={openReleases}>{t('updates.openDownloadPage')}</Button>;
    }
    return <Button size="sm" onClick={() => run(CHANNELS.APP_UPDATE_CHECK)}>
      {phase === 'error' ? t('updates.retryCheck') : t('updates.check')}
    </Button>;
  })();

  const secondary: JSX.Element | null = (() => {
    if (!state || mode === 'disabled' || busy) return null;
    if (sourceMissing) {
      return <Button size="sm" variant="outline" onClick={() => run(CHANNELS.APP_UPDATE_CHECK)}>{t('updates.retryCheck')}</Button>;
    }
    if (phase === 'available' && mode === 'manual') return null;
    return <Button size="sm" variant="ghost" onClick={openReleases}>{t('updates.viewRelease')}</Button>;
  })();

  return (
    <SettingGroup title={t('updates.title')}>
      <SettingRow label={t('updates.background')} hint={t('updates.backgroundHint')}>
        <ToggleSwitch
          checked={settings?.behavior.autoCheckUpdates ?? true}
          disabled={!settings || mode === 'disabled'}
          onChange={setBackground}
          label={t('updates.background')}
        />
      </SettingRow>
      <SettingRow
        label={state ? t('updates.currentVersion', { version: state.currentVersion }) : t('updates.title')}
        stack
      >
        <div className="space-y-3 text-[13px]">
          {state?.error || phase === 'error'
            ? <Notice tone="error">{status}</Notice>
            : <p role="status" aria-live="polite">{status}</p>}

          {phase === 'downloading' && (
            <div className="space-y-2">
              <div
                role="progressbar"
                aria-label={t('updates.downloading', { version: state?.version })}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="iris-progress"
              >
                <div className="iris-progress-fill" style={{ width: `${percent}%` }}>
                  <span className="iris-progress-sheen" aria-hidden="true" />
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-3 text-xs tabular-nums text-muted-foreground">
                <span className="text-[13px] font-medium text-foreground">{percent}%</span>
                {detail && <span className="truncate">{detail}</span>}
              </div>
              <div>
                <Button size="sm" variant="ghost" className="-ml-2 h-7 px-2 text-xs" onClick={() => run(CHANNELS.APP_UPDATE_CANCEL_DOWNLOAD)}>
                  {t('updates.cancelDownload')}
                </Button>
              </div>
            </div>
          )}

          {state?.lastCheckedAt && phase !== 'checking' && (
            <p className="text-xs text-muted-foreground">
              {t('updates.lastChecked', { time: relativeTime(state.lastCheckedAt, i18n.language) })}
            </p>
          )}

          {mode === 'manual' && (
            <div className="space-y-1.5 text-muted-foreground">
              <p>{t('updates.manualIntro')}</p>
              <ol className="list-inside list-decimal space-y-0.5 pl-1">
                <li>{t('updates.manualStepDownload')}</li>
                <li>{t('updates.manualStepQuit')}</li>
                <li>{t('updates.manualStepReplace')}</li>
              </ol>
              <p>{t('updates.manualKeep')}</p>
            </div>
          )}

          {state?.installCanceled && <Notice tone="info">{t('updates.canceled')}</Notice>}
          {error && <Notice tone="error">{error}</Notice>}

          {state?.notes && (
            <details>
              <summary className="cursor-pointer select-none text-foreground">{t('updates.notes')}</summary>
              <p className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                {state.notes}
              </p>
            </details>
          )}

          {(primary || secondary) && (
            <div className="flex flex-wrap items-center gap-2">
              {primary}
              {secondary}
            </div>
          )}
        </div>
      </SettingRow>
    </SettingGroup>
  );
}
