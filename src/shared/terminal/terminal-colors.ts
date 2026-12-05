import type { ThemeId } from '@shared/types';
import { DEFAULT_THEME } from '@shared/theme-catalog';
import { THEME_BASE_COLORS, type ThemeBaseColors } from '@shared/theme-colors';
export type TerminalBaseColors = ThemeBaseColors;
// Terminal OSC queries must describe the terminal, not the surrounding shell.
export const TERMINAL_BASE_COLORS: Record<ThemeId, TerminalBaseColors> = {
  ...THEME_BASE_COLORS,
  iris: { foreground: '#e8e5ed', background: '#26242d' },
};
export function terminalBaseColors(theme: ThemeId | undefined): TerminalBaseColors {
  return TERMINAL_BASE_COLORS[theme ?? DEFAULT_THEME] ?? TERMINAL_BASE_COLORS[DEFAULT_THEME];
}
