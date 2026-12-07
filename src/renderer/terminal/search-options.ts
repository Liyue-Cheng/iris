import type { ISearchOptions } from '@xterm/addon-search';

/** SearchAddon reports result counts only when decorations are enabled. */
export function terminalSearchOptions(caseSensitive: boolean): ISearchOptions {
  return {
    caseSensitive,
    decorations: {
      matchBackground: '#7d6c00',
      matchOverviewRuler: '#f6c177',
      activeMatchBackground: '#bd6500',
      activeMatchColorOverviewRuler: '#eb6f92',
    },
  };
}
