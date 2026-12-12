import { useTranslation } from 'react-i18next';
import { useSettings } from '@renderer/stores/settings-store';
import { getXtermTheme } from '@renderer/theme/xterm-themes';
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

/** A static type specimen using the terminal palette. No shell is started. */
function TerminalSample(): JSX.Element {
  const appearance = useSettings()?.appearance;
  const colors = getXtermTheme(appearance?.theme);
  return (
    <div
      aria-hidden
      className="flex select-none flex-wrap items-center justify-between gap-3 rounded-b-xl px-[18px] py-4"
      style={{
        backgroundColor: colors.background,
        color: colors.foreground,
        fontFamily: appearance?.terminalFontFamily || 'monospace',
        fontSize: appearance?.terminalFontSize,
        lineHeight: appearance?.terminalLineHeight,
      }}
    >
      <div>
        <span style={{ color: colors.blue }}>~/iris</span>{' '}
        <span style={{ color: colors.green }}>❯</span> echo <span style={{ color: colors.magenta }}>"Hello, Iris!"</span>
        <br />
        Hello, Iris!
      </div>
      <div className="flex gap-1.5">
        {(['red', 'yellow', 'green', 'cyan', 'blue', 'magenta'] as const).map((color) => (
          <span key={color} className="size-3 rounded-[3px]" style={{ backgroundColor: colors[color] }} />
        ))}
      </div>
    </div>
  );
}

export function TerminalPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();

  return (
    <div>
      <PanelHeader heading={t('settings.terminal')} />

      <SettingGroup title={t('settings.fonts')}>
        <SettingRow label={t('settings.terminalFont')} stack>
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
            setError={setError}
            patch={(terminalFontSize) => ({ appearance: { terminalFontSize } })}
          />
        </SettingRow>
        <SettingRow label={t('settings.terminalLineHeight')}>
          <NumberCommitInput
            value={settings?.appearance.terminalLineHeight ?? 1.2}
            min={1.0}
            max={2.0}
            step={0.1}
            unit="×"
            setError={setError}
            patch={(terminalLineHeight) => ({ appearance: { terminalLineHeight } })}
          />
        </SettingRow>
        <TerminalSample />
      </SettingGroup>

      <SettingGroup title={t('settings.behavior')}>
        <SettingRow label={t('settings.selectToCopy')} hint={t('settings.selectToCopyHint')}>
          <ToggleSwitch
            checked={settings?.behavior.selectOnCopy ?? true}
            onChange={(v) => void updateSettings({ behavior: { selectOnCopy: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.rightClick')}>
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
      <PanelHeader heading={t('settings.advanced')} />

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
            setError={setError}
            patch={(activeIdleThresholdSeconds) => ({ advanced: { activeIdleThresholdSeconds } })}
          />
        </SettingRow>
      </SettingGroup>
    </div>
  );
}
