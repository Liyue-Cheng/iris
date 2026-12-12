import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Moon, Sun } from 'lucide-react';
import { DARK_THEMES, THEME_GROUPS } from '@shared/theme-catalog';
import type { PaneStyle, ThemeId } from '@shared/types';
import { resolveTitleBarStyle, type TitleBarStyle } from '@shared/window-chrome';
import { SelectMenu, SettingGroup, SettingRow } from './primitives';
import { ThemeLandscape, WorkspacePreview } from './ThemePreview';

const NAMES: Record<ThemeId, string> = {
  paper: 'Paper',
  'saas-light': 'SaaS Light',
  'drenched-blossoms': 'Drenched Blossoms',
  'rose-pine-dawn': 'Rosé Pine Dawn',
  'catppuccin-latte': 'Catppuccin Latte',
  cutie: 'Cutie',
  'saas-dark': 'SaaS Dark',
  'rose-pine': 'Rosé Pine',
  'rose-pine-moon': 'Rosé Pine Moon',
  'catppuccin-mocha': 'Catppuccin Mocha',
  'tokyo-night': 'Tokyo Night',
  'one-dark-pro': 'One Dark Pro',
  dracula: 'Dracula',
  business: 'Nord',
};

function ThemeSwatch({ theme }: { theme: ThemeId }): JSX.Element {
  return (
    <span data-theme={theme} className="relative block size-5 overflow-hidden rounded-full bg-background">
      <svg viewBox="0 0 36 36" aria-hidden>
        <circle cx="23" cy="10" r="4.5" fill="var(--rp-rose)" />
        <path fill="var(--rp-foam)" d="M0 10 Q8 9 20 20 L36 29 V36 H0Z" />
        <path fill="var(--primary)" d="M0 30 Q12 28 20 21 T36 16 V36 H0Z" />
      </svg>
      <span className="absolute inset-0 rounded-full ring-1 ring-inset ring-foreground/15" />
    </span>
  );
}

/** The preview follows the highlighted option. The trigger and the check
 * mark keep showing the applied theme until the settings broadcast. */
export function ThemePicker({ value, paneStyle, titleBarStyle, onChange }: {
  value: ThemeId;
  paneStyle: PaneStyle;
  titleBarStyle: TitleBarStyle;
  onChange: (id: ThemeId) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [highlighted, setHighlighted] = useState<ThemeId | null>(null);
  const preview = highlighted ?? value;
  const dark = DARK_THEMES.includes(preview);
  const ToneIcon = dark ? Moon : Sun;

  return (
    <SettingGroup>
      <div
        data-theme={preview}
        aria-hidden
        className="relative isolate flex h-40 items-start overflow-hidden rounded-t-[11px] bg-background text-foreground [container-type:inline-size]"
      >
        <ThemeLandscape dark={dark} />
        <div className="ml-[4.5%] mt-6 w-[30%]">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground/75">
            <ToneIcon className="size-3.5" />
            {t(dark ? 'settings.darkTheme' : 'settings.lightTheme')}
          </div>
          <div className="mt-1 text-balance text-[4.6cqw] leading-[1.06] tracking-tight [font-family:Georgia,serif]">
            {NAMES[preview]}
          </div>
        </div>
        <WorkspacePreview style={paneStyle} mac={resolveTitleBarStyle(titleBarStyle, window.api.platform) === 'macos'} />
      </div>
      <SettingRow label={t('settings.theme')}>
        <SelectMenu<ThemeId>
          value={value}
          groups={THEME_GROUPS.map(({ tone, themes }) => {
            const Icon = tone === 'light' ? Sun : Moon;
            return {
              label: t(tone === 'light' ? 'settings.lightTheme' : 'settings.darkTheme'),
              icon: <Icon aria-hidden className="size-3.5" />,
              options: themes.map((id) => ({ value: id, label: NAMES[id], icon: <ThemeSwatch theme={id} /> })),
            };
          })}
          onPreview={setHighlighted}
          onChange={onChange}
        />
      </SettingRow>
    </SettingGroup>
  );
}
