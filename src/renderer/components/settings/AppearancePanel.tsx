import { Moon, MoonStar, Sun, Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  DeepPartial,
  LeftPaneHeaderLayout,
  LeftPaneSettings,
  LocalePreference,
  RunningSessionsSettings,
  RunningSessionsShow,
  RunningSessionKind,
  ThemeId,
} from '@shared/types';
import { DEFAULT_THEME, THEME_GROUPS } from '@shared/theme-catalog';
import { useSettings } from '@renderer/stores/settings-store';
import { Checkbox } from '@renderer/components/ui/checkbox';
import { cn } from '@renderer/lib/utils';
import {
  NumberCommitInput,
  PanelHeader,
  Segmented,
  SettingGroup,
  SettingRow,
  ToggleSwitch,
  updateSettings,
  type SetError,
} from './primitives';

type ThemeToneKey =
  | 'settings.lightDefault'
  | 'settings.dark'
  | 'settings.light'
  | 'settings.darkKawaii'
  | 'settings.lightKawaii';

// Display order and grouping come from @shared/theme-catalog.
const THEME_META: Record<ThemeId, { label: string; icon: typeof Moon; toneKey: ThemeToneKey }> = {
  'rose-pine': { label: 'Rosé Pine', icon: Moon, toneKey: 'settings.dark' },
  'rose-pine-dawn': { label: 'Rosé Pine Dawn', icon: Sun, toneKey: 'settings.light' },
  'rose-pine-moon': { label: 'Rosé Pine Moon', icon: MoonStar, toneKey: 'settings.dark' },
  'saas-light': { label: 'SaaS Light', icon: Sun, toneKey: 'settings.light' },
  'saas-dark': { label: 'SaaS Dark', icon: Moon, toneKey: 'settings.dark' },
  'cutie': { label: 'Cutie', icon: Sun, toneKey: 'settings.lightKawaii' },
  'business': { label: 'Nord', icon: Moon, toneKey: 'settings.dark' },
  'one-dark-pro': { label: 'One Dark Pro', icon: Moon, toneKey: 'settings.dark' },
  'dracula': { label: 'Dracula', icon: Moon, toneKey: 'settings.dark' },
  'tokyo-night': { label: 'Tokyo Night', icon: Moon, toneKey: 'settings.dark' },
  'catppuccin-mocha': { label: 'Catppuccin Mocha', icon: Moon, toneKey: 'settings.dark' },
  'catppuccin-latte': { label: 'Catppuccin Latte', icon: Sun, toneKey: 'settings.light' },
  'paper': { label: 'Paper', icon: Sun, toneKey: 'settings.lightDefault' },
  'drenched-blossoms': { label: 'Drenched Blossoms', icon: Sun, toneKey: 'settings.light' },
};

// Hardcoded hex values for inactive-theme previews (CSS vars only resolve for
// the active theme). Sourced from global.css [data-theme] blocks.
// Order: [base, surface, accent, info, secondary-accent]
const THEME_COLORS: Record<ThemeId, [string, string, string, string, string]> = {
  'rose-pine':        ['#191724', '#1f1d2e', '#c4a7e7', '#9ccfd8', '#ebbcba'],
  'rose-pine-dawn':   ['#faf4ed', '#fffaf3', '#907aa9', '#56949f', '#d7827e'],
  'rose-pine-moon':   ['#232136', '#2a273f', '#c4a7e7', '#9ccfd8', '#ea9a97'],
  'saas-light':       ['#ffffff', '#fafafa', '#2563eb', '#0e7490', '#ea580c'],
  'saas-dark':        ['#0a0a0a', '#121214', '#60a5fa', '#38bdf8', '#fb923c'],
  'cutie':            ['#fff8fb', '#ffeef4', '#c558a0', '#b89cd9', '#ff7aa8'],
  'business':         ['#1d2733', '#232e3c', '#81a1c1', '#88c0d0', '#d08770'],
  'one-dark-pro':     ['#282c34', '#21252b', '#c678dd', '#56b6c2', '#d19a66'],
  'dracula':          ['#282a36', '#1e1f29', '#bd93f9', '#8be9fd', '#ffb86c'],
  'tokyo-night':      ['#1a1b26', '#16161e', '#bb9af7', '#7dcfff', '#ff9e64'],
  'catppuccin-mocha': ['#1e1e2e', '#181825', '#cba6f7', '#94e2d5', '#fab387'],
  'catppuccin-latte': ['#eff1f5', '#e6e9ef', '#8839ef', '#179299', '#fe640b'],
  'paper':            ['#ffffff', '#fafaf8', '#b9573a', '#2f6f8f', '#d97757'],
  'drenched-blossoms': ['#fdfaf6', '#faf2f1', '#a63b58', '#2f6b7c', '#e07a8c'],
};

/** A miniature window in the theme's own colours: sidebar, text lines, accent. */
function ThemeSwatch({ id }: { id: ThemeId }): JSX.Element {
  const [base, surface, accent, info, secondary] = THEME_COLORS[id];
  return (
    <span
      aria-hidden
      className="flex h-14 w-full overflow-hidden rounded-md border border-foreground/10"
      style={{ backgroundColor: base }}
    >
      <span className="h-full w-1/4" style={{ backgroundColor: surface }} />
      <span className="flex flex-1 flex-col justify-center gap-1.5 px-2.5">
        <span className="h-1.5 w-3/4 rounded-full" style={{ backgroundColor: accent }} />
        <span className="h-1.5 w-1/2 rounded-full opacity-80" style={{ backgroundColor: info }} />
        <span className="h-1.5 w-2/3 rounded-full opacity-60" style={{ backgroundColor: secondary }} />
      </span>
    </span>
  );
}

export function AppearancePanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const theme = settings?.appearance.theme ?? DEFAULT_THEME;

  return (
    <div>
      <PanelHeader heading={t('settings.appearance')} description={t('settings.appearanceDescription')} />

      {THEME_GROUPS.map((group) => (
        <section key={group.tone} className="mb-6" role="group" aria-label={t(`settings.${group.tone}`)}>
          <h3 className="mb-2 px-1 text-[13px] font-semibold text-foreground">
            {t('settings.themeGroup')} · {t(`settings.${group.tone}`)}
          </h3>
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 lg:grid-cols-4">
            {group.themes.map((id) => {
              const meta = THEME_META[id];
              const selected = theme === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => void updateSettings({ appearance: { theme: id } }, setError)}
                  className={cn(
                    'group relative flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-2 text-left transition-colors',
                    selected ? 'border-primary ring-1 ring-primary/40' : 'border-subtle hover:border-foreground/20',
                  )}
                >
                  <ThemeSwatch id={id} />
                  <span className="flex min-w-0 items-center gap-1.5 px-0.5 text-[12px]">
                    <meta.icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{meta.label}</span>
                    {selected && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-primary" />}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ))}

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
          <Segmented
            value={settings?.appearance.paneStyle ?? 'layered'}
            options={[
              { value: 'cards', label: t('settings.paneStyleCards') },
              { value: 'layered', label: t('settings.paneStyleLayered') },
              { value: 'columns', label: t('settings.paneStyleColumns') },
              { value: 'floating', label: t('settings.paneStyleFloating') },
            ]}
            onChange={(v) => void updateSettings({ appearance: { paneStyle: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.uiZoom')} hint={t('settings.uiZoomHint')}>
          <NumberCommitInput
            value={settings?.appearance.uiZoom ?? 1.0}
            min={0.75}
            max={1.5}
            step={0.05}
            unit="×"
            onCommit={(v) => void updateSettings({ appearance: { uiZoom: v } }, setError)}
          />
        </SettingRow>
      </SettingGroup>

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
      <div
        aria-disabled={!enabled}
        className={cn('divide-y divide-subtle', !enabled && 'pointer-events-none opacity-50')}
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
            onCommit={(v) => setRunning({ maxRows: Math.round(v) })}
          />
        </SettingRow>
      </div>
    </SettingGroup>
  );
}

export function EditorPanel({ setError }: { setError: SetError }): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const behavior = settings?.behavior;

  return (
    <div>
      <PanelHeader heading={t('settings.editorGroup')} description={t('settings.editorDescription')} />

      <SettingGroup title={t('settings.editorSaving')}>
        <SettingRow label={t('settings.autosave')} hint={t('settings.autosaveHint')}>
          <ToggleSwitch
            checked={behavior?.editorAutosave ?? true}
            onChange={(v) => void updateSettings({ behavior: { editorAutosave: v } }, setError)}
          />
        </SettingRow>
        <SettingRow label={t('settings.autosaveDelay')} hint={t('settings.autosaveDelayHint')}>
          <NumberCommitInput
            value={behavior?.editorAutosaveDelayMs ?? 1500}
            min={300}
            max={10000}
            step={100}
            unit="ms"
            onCommit={(v) => void updateSettings({ behavior: { editorAutosaveDelayMs: v } }, setError)}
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
