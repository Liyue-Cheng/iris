import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  DeepPartial,
  LeftPaneHeaderLayout,
  LeftPaneSettings,
  LocalePreference,
  PaneStyle,
  RunningSessionsSettings,
  RunningSessionsShow,
  RunningSessionKind,
} from '@shared/types';
import { DEFAULT_THEME } from '@shared/theme-catalog';
import { useSettings } from '@renderer/stores/settings-store';
import { Checkbox } from '@renderer/components/ui/checkbox';
import { cn } from '@renderer/lib/utils';
import {
  NumberCommitInput,
  PanelHeader,
  Segmented,
  SelectMenu,
  SettingGroup,
  SettingRow,
  ToggleSwitch,
  updateSettings,
  type SetError,
} from './primitives';
import { ThemePicker } from './ThemePicker';

/** The same pane boundaries as the large workspace preview, at icon scale. */
function LayoutIcon({ style }: { style: PaneStyle }): JSX.Element {
  return (
    <svg width="24" height="16" viewBox="0 0 24 16" fill="none" stroke="currentColor" strokeWidth="1.2">
      {style === 'cards' ? (
        <>
          {[1, 9, 17].map((x) => <rect key={x} x={x} y="1.5" width="6" height="13" rx="1.5" fill="currentColor" fillOpacity=".1" />)}
        </>
      ) : (
        <>
          <rect x="1" y="1" width="22" height="14" rx="2.5" strokeOpacity={style === 'columns' ? 1 : 0.5} />
          {style === 'columns' && <path d="M7 1v14m9-14v14" />}
          {style === 'layered' && (
            <>
              <path d="M7 1v14" strokeOpacity=".65" />
              <rect x="14" y="3.5" width="6.5" height="9" rx="1.25" fill="currentColor" fillOpacity=".18" />
            </>
          )}
          {style === 'floating' && (
            <>
              <rect x="7" y="3.5" width="13.5" height="9" rx="1.25" fill="currentColor" fillOpacity=".12" />
              <path d="M14 3.5v9" strokeOpacity=".65" />
            </>
          )}
        </>
      )}
    </svg>
  );
}

export function AppearancePanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const theme = settings?.appearance.theme ?? DEFAULT_THEME;
  const paneStyle = settings?.appearance.paneStyle ?? 'layered';
  const [preview, setPreview] = useState<PaneStyle | null>(null);
  const experimental = t('settings.paneStyleExperimental');

  return (
    <div>
      <PanelHeader heading={t('settings.appearance')} />
      <div className="mb-7 [--control-width:14rem] [&:lang(en)]:[--control-width:18.5rem]">
        <ThemePicker
          value={theme}
          paneStyle={preview ?? paneStyle}
          titleBarStyle={settings?.appearance.titleBarStyle ?? 'system'}
          onChange={(id) => void updateSettings({ appearance: { theme: id } }, setError)}
        />

        <SettingGroup title={t('settings.interface')}>
          <SettingRow label={t('settings.titleBarStyle')}>
            <Segmented
              value={settings?.appearance.titleBarStyle ?? 'system'}
              options={[
                { value: 'system', label: t('locale.system') },
                { value: 'macos', label: 'macOS' },
                { value: 'windows', label: 'Windows' },
              ]}
              onChange={(v) => void updateSettings({ appearance: { titleBarStyle: v } }, setError)}
            />
          </SettingRow>
          <SettingRow label={t('locale.label')}>
            <Segmented
              value={settings?.locale ?? 'system'}
              options={[
                { value: 'system', label: t('locale.system') },
                { value: 'zh-CN', label: t('locale.zhCN') },
                { value: 'en-US', label: t('locale.enUS') },
              ]}
              onChange={(v) => void updateSettings({ locale: v as LocalePreference }, setError)}
            />
          </SettingRow>
          <SettingRow label={t('settings.paneStyle')}>
            <SelectMenu<PaneStyle>
              value={paneStyle}
              options={[
                { value: 'cards', label: t('settings.paneStyleCards'), icon: <LayoutIcon style="cards" /> },
                { value: 'layered', label: t('settings.paneStyleLayered'), icon: <LayoutIcon style="layered" /> },
                { value: 'columns', label: t('settings.paneStyleColumns'), icon: <LayoutIcon style="columns" />, detail: experimental },
                { value: 'floating', label: t('settings.paneStyleFloating'), icon: <LayoutIcon style="floating" />, detail: experimental },
              ]}
              onPreview={setPreview}
              onChange={(v) => void updateSettings({ appearance: { paneStyle: v } }, setError)}
            />
          </SettingRow>
          <SettingRow label={t('settings.uiZoom')}>
            <NumberCommitInput
              value={Number(((settings?.appearance.uiZoom ?? 1) * 100).toPrecision(15))}
              min={75}
              max={150}
              step={5}
              unit="%"
              setError={setError}
              patch={(v) => ({ appearance: { uiZoom: v / 100 } })}
            />
          </SettingRow>
        </SettingGroup>
      </div>

      <LeftPaneSettingsGroup setError={setError} />
    </div>
  );
}

/** Checkbox order in Appearance → Left pane; reported states, then guesses. */
const REPORTED_KINDS: readonly RunningSessionKind[] = ['blocked', 'working', 'idle', 'error', 'done'];
const UNREPORTED_KINDS: readonly RunningSessionKind[] = ['unreportedActive', 'unreportedIdle'];

/** Appearance → Left pane: header layout and the sessions area. */
function LeftPaneSettingsGroup({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const leftPane = settings?.appearance.leftPane;
  const running = leftPane?.runningSessions;
  const setLeftPane = (patch: DeepPartial<LeftPaneSettings>): void =>
    void updateSettings({ appearance: { leftPane: patch } }, setError);
  const enabled = running?.enabled ?? true;
  const kindCheckbox = (kind: RunningSessionKind): JSX.Element => {
    const id = `running-sessions-include-${kind}`;
    return (
      <div key={kind} className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={running?.include[kind] ?? false}
          disabled={!enabled}
          onCheckedChange={(checked) => setRunning({ include: { [kind]: checked } })}
        />
        <label htmlFor={id} className="cursor-pointer select-none text-[13px] leading-snug">
          {t(`runningSessions.kind.${kind}`)}
        </label>
      </div>
    );
  };
  const setRunning = (patch: DeepPartial<RunningSessionsSettings>): void =>
    void updateSettings({ appearance: { leftPane: { runningSessions: patch } } }, setError);

  return (
    <SettingGroup title={t('runningSessions.settingsGroup')}>
      <SettingRow label={t('runningSessions.headerLayout')} hint={t('runningSessions.headerLayoutHint')}>
        <Segmented<LeftPaneHeaderLayout>
          value={leftPane?.headerLayout ?? 'compact'}
          options={[
            { value: 'compact', label: t('runningSessions.headerLayoutCompact') },
            { value: 'views', label: t('runningSessions.headerLayoutViews') },
          ]}
          onChange={(v) => setLeftPane({ headerLayout: v })}
        />
      </SettingRow>
      <SettingRow
        label={t('runningSessions.showNewWorkspace')}
        hint={t('runningSessions.showNewWorkspaceHint')}
      >
        <ToggleSwitch
          checked={leftPane?.showNewWorkspace ?? true}
          label={t('runningSessions.showNewWorkspace')}
          onChange={(v) => setLeftPane({ showNewWorkspace: v })}
        />
      </SettingRow>
      <SettingRow label={t('runningSessions.enabled')} hint={t('runningSessions.enabledHint')}>
        <ToggleSwitch
          checked={enabled}
          label={t('runningSessions.enabled')}
          onChange={(v) => setRunning({ enabled: v })}
        />
      </SettingRow>
      {/* Dependent options stay visible but inert while the area is off. */}
      <fieldset
        disabled={!enabled}
        className={cn('min-w-0 divide-y divide-foreground/[0.08]', !enabled && 'pointer-events-none opacity-50')}
      >
        <SettingRow label={t('runningSessions.show')} hint={t('runningSessions.showHint')}>
          <Segmented<RunningSessionsShow>
            value={running?.show ?? 'hidden'}
            options={[
              { value: 'hidden', label: t('runningSessions.showHidden') },
              { value: 'all', label: t('runningSessions.showAll') },
            ]}
            onChange={(v) => setRunning({ show: v })}
          />
        </SettingRow>
        <SettingRow label={t('runningSessions.include')} hint={t('runningSessions.includeHint')} stack>
          <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {REPORTED_KINDS.map(kindCheckbox)}
          </div>
          <div className="mb-2 mt-3.5 text-xs text-muted-foreground">
            {t('runningSessions.unreportedHeading')}
          </div>
          <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {UNREPORTED_KINDS.map(kindCheckbox)}
          </div>
        </SettingRow>
        <SettingRow label={t('runningSessions.maxRows')} hint={t('runningSessions.maxRowsHint')}>
          <NumberCommitInput
            value={running?.maxRows ?? 5}
            min={1}
            max={20}
            step={1}
            integer
            setError={setError}
            patch={(maxRows) => ({ appearance: { leftPane: { runningSessions: { maxRows } } } })}
          />
        </SettingRow>
      </fieldset>
    </SettingGroup>
  );
}

export function EditorPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const behavior = settings?.behavior;

  return (
    <div>
      <PanelHeader heading={t('settings.editorGroup')} />

      <SettingGroup title={t('settings.editorSaving')}>
        <SettingRow label={t('settings.autosave')} hint={t('settings.autosaveHint')}>
          <ToggleSwitch
            checked={behavior?.editorAutosave ?? true}
            onChange={(v) => void updateSettings({ behavior: { editorAutosave: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.autosaveDelay')}>
          <NumberCommitInput
            value={behavior?.editorAutosaveDelayMs ?? 1500}
            min={300}
            max={10000}
            step={100}
            unit="ms"
            setError={setError}
            patch={(editorAutosaveDelayMs) => ({ behavior: { editorAutosaveDelayMs } })}
          />
        </SettingRow>
        <SettingRow label={t('settings.saveOnBlur')} hint={t('settings.saveOnBlurHint')}>
          <ToggleSwitch
            checked={behavior?.editorSaveOnBlur ?? true}
            onChange={(v) => void updateSettings({ behavior: { editorSaveOnBlur: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.conflictPolicy')} hint={t('settings.conflictPolicyHint')}>
          <Segmented
            value={behavior?.editorConflictPolicy ?? 'ask'}
            options={[
              { value: 'ask', label: t('settings.ask') },
              { value: 'overwrite', label: t('settings.overwrite') },
            ]}
            onChange={(v) => void updateSettings({ behavior: { editorConflictPolicy: v } }, setError)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.editorLayout')}>
        <SettingRow label={t('settings.bodyAlign')}>
          <Segmented
            value={behavior?.editorBodyAlign ?? 'center'}
            options={[
              { value: 'center', label: t('settings.center') },
              { value: 'left', label: t('settings.left') },
            ]}
            onChange={(v) => void updateSettings({ behavior: { editorBodyAlign: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.bodyWidth')}>
          <Segmented
            value={String(behavior?.editorMaxWidth ?? 58)}
            options={[
              { value: '48', label: t('settings.narrow') },
              { value: '58', label: t('settings.medium') },
              { value: '72', label: t('settings.wide') },
            ]}
            onChange={(v) => void updateSettings({ behavior: { editorMaxWidth: Number(v) } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.blockEdit')} hint={t('settings.blockEditHint')}>
          <ToggleSwitch
            checked={behavior?.editorBlockEdit ?? false}
            onChange={(v) => void updateSettings({ behavior: { editorBlockEdit: v } }, setError)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('settings.htmlPreview')}>
        <SettingRow label={t('settings.htmlPreviewScripts')} hint={t('settings.htmlPreviewScriptsHint')}>
          <ToggleSwitch
            checked={behavior?.htmlPreviewScripts ?? true}
            onChange={(v) => void updateSettings({ behavior: { htmlPreviewScripts: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.htmlPreviewNetwork')} hint={t('settings.htmlPreviewNetworkHint')}>
          <ToggleSwitch
            checked={behavior?.htmlPreviewNetwork ?? false}
            onChange={(v) => void updateSettings({ behavior: { htmlPreviewNetwork: v } }, setError)}
          />
        </SettingRow>
      </SettingGroup>
    </div>
  );
}
