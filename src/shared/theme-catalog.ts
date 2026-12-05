import type { ThemeId } from '@shared/types';

/** Theme a fresh install starts with, and the fallback whenever the theme is
 *  not known yet (renderer boot, missing settings). A neutral palette on
 *  purpose: the distinctive themes are a choice, not a first impression. */
export const DEFAULT_THEME: ThemeId = 'paper';

/** Display order (title-bar menu, settings page), issue 2026-11-26-优化颜色.
 *  Grouped by tone because light-or-dark is the first thing people pick.
 *  Paper leads the light group as the default, followed by the SaaS baseline,
 *  then other Iris originals, then
 *  community classics, then themes styled after a specific product last. */
export const LIGHT_THEMES: readonly ThemeId[] = [
  'paper',
  'saas-light',
  'drenched-blossoms',
  'rose-pine-dawn',
  'catppuccin-latte',
  'cutie',
];

export const DARK_THEMES: readonly ThemeId[] = [
  'saas-dark',
  'rose-pine',
  'rose-pine-moon',
  'catppuccin-mocha',
  'tokyo-night',
  'one-dark-pro',
  'dracula',
  'business',
  'windows-terminal',
  'ubuntu',
];

export const THEME_GROUPS: ReadonlyArray<{ tone: 'light' | 'dark'; themes: readonly ThemeId[] }> = [
  { tone: 'light', themes: LIGHT_THEMES },
  { tone: 'dark', themes: DARK_THEMES },
];
