/**
 * Top bar: app identity + appearance/settings shortcuts. Doubles as the
 * frameless window's drag region (frame:false) and hosts the Windows caption
 * buttons; window verbs go through the window:* UI-helper channels.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Moon, Sun, MoonStar, Palette, Minus, Square, Copy, X, Cog } from 'lucide-react';
import type { DeepPartial, Settings, ThemeId } from '@shared/types';
import { CHANNELS, EVENTS } from '@shared/protocol';
import { cn } from '@renderer/lib/utils';
import { openSettings } from '@renderer/components/settings/SettingsDialog';
import { openHealthDialog } from '@renderer/components/ui/health-dialog';
import { pipeline } from '@renderer/cpu';
import { useSettings } from '@renderer/stores/settings-store';
import { useProject } from '@renderer/stores/project-store';
import { Button } from '@renderer/components/ui/button';
import { HealthIndicator } from '@renderer/components/ui/health-indicator';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';
import { DEFAULT_THEME, THEME_GROUPS } from '@shared/theme-catalog';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@renderer/components/ui/tooltip';
import { attemptAction, runUserAction } from '@renderer/lib/action-runtime';

const THEME_LABELS: Record<ThemeId, { label: string; icon: typeof Moon }> = {
  'rose-pine': { label: 'Rosé Pine', icon: Moon },
  'rose-pine-dawn': { label: 'Rosé Pine Dawn', icon: Sun },
  'rose-pine-moon': { label: 'Rosé Pine Moon', icon: MoonStar },
  'saas-light': { label: 'SaaS Light', icon: Sun },
  'saas-dark': { label: 'SaaS Dark', icon: Moon },
  cutie: { label: 'Cutie', icon: Sun },
  business: { label: 'Business', icon: Moon },
  ubuntu: { label: 'Ubuntu', icon: Moon },
  'windows-terminal': { label: 'Windows Terminal', icon: Moon },
  'one-dark-pro': { label: 'One Dark Pro', icon: Moon },
  dracula: { label: 'Dracula', icon: Moon },
  'tokyo-night': { label: 'Tokyo Night', icon: Moon },
  'catppuccin-mocha': { label: 'Catppuccin Mocha', icon: Moon },
  'catppuccin-latte': { label: 'Catppuccin Latte', icon: Sun },
  paper: { label: 'Paper', icon: Sun },
  'drenched-blossoms': { label: 'Drenched Blossoms', icon: Sun },
};

function ProjectCrumb(): JSX.Element | null {
  const { phase, scan } = useProject();
  if (phase !== 'ready' || !scan) return null;
  return (
    <span className="truncate text-xs text-muted-foreground" aria-label={scan.projectRoot}>
      — {scan.projectRoot}
    </span>
  );
}

/** Windows-layout caption buttons (minimize / maximize-restore / close). */
function WindowControls(): JSX.Element {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    void attemptAction(() =>
      window.api.invoke<undefined, boolean>(CHANNELS.WINDOW_IS_MAXIMIZED),
    ).then((outcome) => {
      if (outcome.status === 'ok') setMaximized(outcome.value);
    });
    return window.api.on<{ maximized: boolean }>(EVENTS.WINDOW_MAXIMIZED_CHANGED, (e) =>
      setMaximized(e.maximized),
    );
  }, []);

  const caption =
    'flex h-10 w-11 items-center justify-center text-muted-foreground hover:text-foreground';

  return (
    <div className="app-region-no-drag ml-1 flex shrink-0 self-start">
      <button
        type="button"
        aria-label={t('layout.minimize')}
        className={cn(caption, 'hover:bg-muted')}
        onClick={() => void runUserAction(
          { title: t('errors.windowActionFailed'), dedupeKey: 'window:minimize' },
          () => window.api.invoke(CHANNELS.WINDOW_MINIMIZE),
        )}
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={maximized ? t('layout.restore') : t('layout.maximize')}
        className={cn(caption, 'hover:bg-muted')}
        onClick={() => void runUserAction(
          { title: t('errors.windowActionFailed'), dedupeKey: 'window:maximize' },
          () => window.api.invoke(CHANNELS.WINDOW_MAXIMIZE_TOGGLE),
        )}
      >
        {maximized ? (
          <Copy className="h-3 w-3 -scale-x-100" />
        ) : (
          <Square className="h-3 w-3" />
        )}
      </button>
      <button
        type="button"
        aria-label={t('layout.closeWindow')}
        className={cn(caption, 'hover:bg-[var(--rp-love)] hover:text-[var(--rp-base)]')}
        onClick={() => void runUserAction(
          { title: t('errors.windowActionFailed'), dedupeKey: 'window:close' },
          () => window.api.invoke(CHANNELS.WINDOW_CLOSE),
        )}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function TitleBar(): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();

  const theme = settings?.appearance.theme ?? DEFAULT_THEME;
  // The title bar shares the backdrop of the pane shell below it (ThreePane).
  const layered = settings?.appearance.paneStyle === 'layered';

  function switchTheme(next: string): void {
    // Side effect → instruction. The store updates when the main process
    // broadcasts evt:settings:changed; nothing is mutated locally.
    const partial: DeepPartial<Settings> = { appearance: { theme: next as ThemeId } };
    void runUserAction(
      { title: t('errors.settingsPersistenceFailed'), dedupeKey: 'settings:theme' },
      () => pipeline.dispatch('settings.update', partial),
    );
  }

  return (
    <div
      className={cn(
        'app-region-drag flex h-10 shrink-0 items-center gap-2 pl-3',
        layered ? 'iris-on-shell bg-shell' : 'bg-card',
      )}
    >
      <span className="text-sm font-semibold tracking-wide text-primary">Iris</span>
      <ProjectCrumb />
      <div className="app-region-no-drag ml-auto flex shrink-0 items-center gap-1.5">
        <HealthIndicator onOpenAll={openHealthDialog} />
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon">
                  <Palette />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{t('layout.theme')}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="max-h-[70vh] overflow-y-auto">
            <DropdownMenuRadioGroup value={theme} onValueChange={switchTheme}>
              {THEME_GROUPS.map((group, gi) => (
                <div key={group.tone} role="group" aria-label={t(`settings.${group.tone}`)}>
                  {gi > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    {t(`settings.${group.tone}`)}
                  </DropdownMenuLabel>
                  {group.themes.map((id) => {
                    const { label, icon: Icon } = THEME_LABELS[id];
                    return (
                      <DropdownMenuRadioItem key={id} value={id}>
                        <Icon className="mr-2 h-4 w-4" />
                        {label}
                      </DropdownMenuRadioItem>
                    );
                  })}
                </div>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" onClick={() => openSettings()}>
              <Cog />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t('layout.settings')}</TooltipContent>
        </Tooltip>
      </div>

      <WindowControls />
    </div>
  );
}
