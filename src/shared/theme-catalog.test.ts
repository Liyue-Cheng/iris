import { describe, expect, it } from 'vitest';
import { DARK_THEMES, DEFAULT_THEME, LIGHT_THEMES } from '@shared/theme-catalog';
import { THEME_BASE_COLORS } from '@shared/theme-colors';
import { isLightTheme } from '@shared/terminal/xterm-themes';
import type { ThemeId } from '@shared/types';

describe('theme catalog', () => {
  const all = Object.keys(THEME_BASE_COLORS) as ThemeId[];

  it('lists every theme exactly once', () => {
    const listed = [...LIGHT_THEMES, ...DARK_THEMES];
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...all].sort());
  });

  it('uses matching terminal tones except the intentionally mixed Iris theme', () => {
    for (const id of LIGHT_THEMES) expect(isLightTheme(id), id).toBe(id !== 'iris');
    for (const id of DARK_THEMES) expect(isLightTheme(id), id).toBe(false);
  });

  it('leads the light group with the default Iris theme', () => {
    expect(DEFAULT_THEME).toBe('iris');
    expect(LIGHT_THEMES[0]).toBe('iris');
    expect(DARK_THEMES[0]).toBe('saas-dark');
  });
});
