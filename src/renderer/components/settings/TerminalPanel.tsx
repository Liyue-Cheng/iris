import { useTranslation } from 'react-i18next';
import { useSettings } from '@renderer/stores/settings-store';
import {
  CommitInput,
  NumberCommitInput,
  PanelHeader,
  Segmented,
  SettingGroup,
  SettingRow,
  ToggleSwitch,
  updateSettings,
  type SetError,
} from './primitives';

export function TerminalPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();

  return (
    <div>
      <PanelHeader heading={t('settings.terminal')} description={t('settings.terminalDescription')} />

      <SettingGroup title={t('settings.fonts')}>
        <SettingRow label={t('settings.terminalFont')} hint={t('settings.terminalFontHint')} stack>
          <CommitInput
            mono
            value={settings?.appearance.terminalFontFamily ?? ''}
            placeholder="'Cascadia Mono', Consolas, monospace"
            onCommit={(v) => void updateSettings({ appearance: { terminalFontFamily: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.terminalFontSize')}>
          <NumberCommitInput
            value={settings?.appearance.terminalFontSize ?? 13}
            min={8}
            max={24}
            step={1}
            unit="px"
            onCommit={(v) => void updateSettings({ appearance: { terminalFontSize: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.terminalLineHeight')} hint={t('settings.terminalLineHeightHint')}>
          <NumberCommitInput
            value={settings?.appearance.terminalLineHeight ?? 1.2}
            min={1.0}
            max={2.0}
            step={0.1}
            unit="×"
            onCommit={(v) => void updateSettings({ appearance: { terminalLineHeight: v } }, setError)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.behavior')}>
        <SettingRow label={t('settings.selectToCopy')} hint={t('settings.selectToCopyHint')}>
          <ToggleSwitch
            checked={settings?.behavior.selectOnCopy ?? true}
            onChange={(v) => void updateSettings({ behavior: { selectOnCopy: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.rightClick')} hint={t('settings.rightClickHint')}>
          <Segmented
            value={settings?.behavior.terminalRightClick ?? 'menu'}
            options={[
              { value: 'menu', label: t('settings.menu') },
              { value: 'paste', label: t('settings.directPaste') },
            ]}
            onChange={(v) => void updateSettings({ behavior: { terminalRightClick: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.docDrop')} hint={t('settings.docDropHint')}>
          <Segmented
            value={settings?.behavior.terminalDocDrop ?? 'content'}
            options={[
              { value: 'path', label: t('settings.path') },
              { value: 'content', label: t('settings.fullContent') },
            ]}
            onChange={(v) => void updateSettings({ behavior: { terminalDocDrop: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.renderer')} hint={t('settings.rendererHint')}>
          <Segmented
            value={settings?.advanced.terminalRenderer ?? 'auto'}
            options={[
              { value: 'auto', label: 'auto' },
              { value: 'webgl', label: 'WebGL' },
              { value: 'dom', label: 'DOM' },
            ]}
            onChange={(v) => void updateSettings({ advanced: { terminalRenderer: v } }, setError)}
          />
        </SettingRow>
      </SettingGroup>
    </div>
  );
}

export function AdvancedPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();

  return (
    <div>
      <PanelHeader heading={t('settings.advanced')} description={t('settings.advancedDescription')} />

      <SettingGroup title={t('settings.behavior')}>
        <SettingRow label={t('settings.restoreProjects')} hint={t('settings.restoreProjectsHint')}>
          <ToggleSwitch
            checked={settings?.behavior.restoreProjectsOnStartup ?? false}
            onChange={(v) => void updateSettings({ behavior: { restoreProjectsOnStartup: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.confirmQuit')} hint={t('settings.confirmQuitHint')}>
          <ToggleSwitch
            checked={settings?.behavior.confirmOnQuit ?? true}
            onChange={(v) => void updateSettings({ behavior: { confirmOnQuit: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.autoCheckTodosOnDone')} hint={t('settings.autoCheckTodosOnDoneHint')}>
          <ToggleSwitch
            checked={settings?.behavior.autoCheckTodosOnDone ?? false}
            onChange={(v) => void updateSettings({ behavior: { autoCheckTodosOnDone: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.idleThreshold')} hint={t('settings.idleThresholdHint')}>
          <NumberCommitInput
            value={settings?.advanced.activeIdleThresholdSeconds ?? 2}
            min={0.1}
            max={60}
            step={0.1}
            unit="s"
            onCommit={(v) => void updateSettings({ advanced: { activeIdleThresholdSeconds: v } }, setError)}
          />
        </SettingRow>
      </SettingGroup>
    </div>
  );
}
