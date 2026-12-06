import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CHANNELS } from '@shared/protocol';
import { Button } from '@renderer/components/ui/button';
import { useUpdateState } from '@renderer/stores/update-store';
import { useSettings } from '@renderer/stores/settings-store';
import { Notice, SettingGroup, SettingRow, updateSettings } from './primitives';

export function UpdatePanel(): JSX.Element {
  const { t } = useTranslation();
  const state = useUpdateState();
  const settings = useSettings();
  const [error, setError] = useState<string | null>(null);
  const run = (channel: string): void => {
    setError(null);
    void window.api.invoke(channel).catch(() => setError(t('updates.actionError')));
  };
  const busy = state && ['checking', 'downloading', 'installing'].includes(state.phase);
  return (
    <SettingGroup title={t('updates.title')}>
      <SettingRow label={t('updates.background')} hint={t('updates.backgroundHint')}>
        <input type="checkbox" aria-label={t('updates.background')}
          checked={settings?.behavior.autoCheckUpdates ?? true}
          disabled={!settings || state?.mode === 'disabled'}
          onChange={(event) => {
            void updateSettings({ behavior: { autoCheckUpdates: event.target.checked } }, setError).catch(() => setError(t('updates.actionError')));
          }} />
      </SettingRow>
      <SettingRow label={state ? t('updates.currentVersion', { version: state.currentVersion }) : t('updates.title')} stack>
        <div className="space-y-3 text-[13px]">
          <p role="status" aria-live="polite">
            {!state ? t('updates.loadError') : state.mode === 'disabled' ? t('updates.disabled') :
              state.phase === 'available' ? t('updates.available', { version: state.version }) :
                t(`updates.${state.phase}`)}
          </p>
          {state?.mode === 'manual' && <p className="text-muted-foreground">{t('updates.manual')}</p>}
          {state?.phase === 'downloading' && <div>
            <progress className="w-full" aria-label={t('updates.downloading')} max={100} value={state.percent ?? 0} />
            <span>{Math.round(state.percent ?? 0)}%</span>
          </div>}
          {state?.installCanceled && <Notice tone="info">{t('updates.canceled')}</Notice>}
          {state?.error && <Notice tone="error">{t(`updates.${state.error}Error`)}</Notice>}
          {error && <Notice tone="error">{error}</Notice>}
          {state?.version && <p>{t('updates.newVersion', { version: state.version })}</p>}
          {state?.notes && <details>
            <summary className="cursor-pointer">{t('updates.notes')}</summary>
            <p className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">{state.notes}</p>
          </details>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!state || state.mode === 'disabled' || !!busy || state.phase === 'downloaded'}
              onClick={() => run(CHANNELS.APP_UPDATE_CHECK)}>{t('updates.check')}</Button>
            {state?.mode === 'install' && (state.phase === 'available' || state.error === 'download') &&
              <Button size="sm" disabled={!!busy} onClick={() => run(CHANNELS.APP_UPDATE_DOWNLOAD)}>{t('updates.download')}</Button>}
            {state?.phase === 'downloaded' && <Button size="sm" onClick={() => run(CHANNELS.APP_UPDATE_INSTALL)}>{t('updates.install')}</Button>}
            <Button size="sm" variant="ghost" onClick={() => {
              void window.api.invoke(CHANNELS.APP_OPEN_EXTERNAL_LINK, { id: 'releases' }).catch(() => setError(t('updates.actionError')));
            }}>{t('settings.aboutReleases')}</Button>
          </div>
        </div>
      </SettingRow>
    </SettingGroup>
  );
}
