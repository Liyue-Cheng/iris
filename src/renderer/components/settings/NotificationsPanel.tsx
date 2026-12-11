import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CHANNELS } from '@shared/protocol';
import type { DesktopNotificationTestResult } from '@shared/types';
import { Button } from '@renderer/components/ui/button';
import { useSettings } from '@renderer/stores/settings-store';
import {
  Notice,
  PanelHeader,
  Segmented,
  SettingGroup,
  SettingRow,
  ToggleSwitch,
  updateSettings,
  type SetError,
} from './primitives';

/** Presets for the “Done” minimum duration, in seconds. 0 = every time. */
const DONE_MIN_PRESETS = [0, 10, 30, 60, 300] as const;

type TestState = { phase: 'idle' } | { phase: 'running' } | ({ phase: 'done' } & DesktopNotificationTestResult);

export function NotificationsPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const notifications = settings?.notifications;
  const enabled = notifications?.enabled ?? true;
  const [test, setTest] = useState<TestState>({ phase: 'idle' });
  const doneMin = notifications?.doneMinSeconds ?? 30;
  // A hand-edited value outside the presets still shows as the selected option.
  const doneMinOptions: number[] = (DONE_MIN_PRESETS as readonly number[]).includes(doneMin)
    ? [...DONE_MIN_PRESETS]
    : [...DONE_MIN_PRESETS, doneMin].sort((a, b) => a - b);
  const durationLabel = (seconds: number): string => {
    if (seconds === 0) return t('settings.notifyDoneAlways');
    if (seconds % 60 === 0) return t('settings.notifyDurationMinutes', { count: seconds / 60 });
    return t('settings.notifyDurationSeconds', { count: seconds });
  };

  // Named `run`: a panel command that catches and renders its own failures.
  const run = async (): Promise<void> => {
    setTest({ phase: 'running' });
    try {
      const result = await window.api.invoke<{ title: string; body: string }, DesktopNotificationTestResult>(
        CHANNELS.NOTIFICATION_TEST,
        { title: t('notifications.testTitle'), body: t('notifications.testBody') },
      );
      setTest({ phase: 'done', ...result });
    } catch (error) {
      setTest({ phase: 'done', status: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  };

  return (
    <div>
      <PanelHeader heading={t('settings.notifications')} description={t('settings.notificationsDescription')} />

      {test.phase === 'done' && test.status === 'unsupported' && (
        <Notice tone="warning" heading={t('settings.notifyTestUnsupported')} />
      )}
      {test.phase === 'done' && test.status === 'failed' && (
        <Notice tone="error" heading={t('settings.notifyTestFailed')}>
          {test.error}
        </Notice>
      )}
      {test.phase === 'done' && test.status === 'sent' && (
        <Notice tone="info" heading={t('settings.notifyTestSent')}>
          {t('settings.notifyTestSentHint')}
        </Notice>
      )}

      <SettingGroup title={t('settings.notifyGeneral')}>
        <SettingRow label={t('settings.notifyEnabled')} hint={t('settings.notifyEnabledHint')}>
          <ToggleSwitch
            checked={enabled}
            label={t('settings.notifyEnabled')}
            onChange={(v) => void updateSettings({ notifications: { enabled: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.notifyTest')} hint={t('settings.notifyTestHint')}>
          <Button
            variant="outline"
            size="sm"
            disabled={test.phase === 'running'}
            onClick={() => void run()}
          >
            {t('settings.notifyTestButton')}
          </Button>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.notifyEvents')}>
        <SettingRow label={t('settings.notifyAttention')} hint={t('settings.notifyAttentionHint')}>
          <ToggleSwitch
            checked={notifications?.onAttention ?? true}
            disabled={!enabled}
            label={t('settings.notifyAttention')}
            onChange={(v) => void updateSettings({ notifications: { onAttention: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.notifyError')} hint={t('settings.notifyErrorHint')}>
          <ToggleSwitch
            checked={notifications?.onError ?? true}
            disabled={!enabled}
            label={t('settings.notifyError')}
            onChange={(v) => void updateSettings({ notifications: { onError: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.notifyDone')} hint={t('settings.notifyDoneHint')}>
          <ToggleSwitch
            checked={notifications?.onDone ?? true}
            disabled={!enabled}
            label={t('settings.notifyDone')}
            onChange={(v) => void updateSettings({ notifications: { onDone: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.notifyDoneMin')} hint={t('settings.notifyDoneMinHint')}>
          <fieldset disabled={!enabled || !(notifications?.onDone ?? true)} className="disabled:pointer-events-none disabled:opacity-50">
            <Segmented
              value={String(doneMin)}
              options={doneMinOptions.map((seconds) => ({
                value: String(seconds),
                label: durationLabel(seconds),
              }))}
              onChange={(v) => void updateSettings({ notifications: { doneMinSeconds: Number(v) } }, setError)}
            />
          </fieldset>
        </SettingRow>
        <SettingRow label={t('settings.notifyFlash')} hint={t('settings.notifyFlashHint')}>
          <ToggleSwitch
            checked={notifications?.flashTaskbar ?? true}
            disabled={!enabled || !(notifications?.onAttention ?? true)}
            label={t('settings.notifyFlash')}
            onChange={(v) => void updateSettings({ notifications: { flashTaskbar: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.notifySound')} hint={t('settings.notifySoundHint')}>
          <ToggleSwitch
            checked={notifications?.sound ?? true}
            disabled={!enabled}
            label={t('settings.notifySound')}
            onChange={(v) => void updateSettings({ notifications: { sound: v } }, setError)}
          />
        </SettingRow>
      </SettingGroup>
    </div>
  );
}
