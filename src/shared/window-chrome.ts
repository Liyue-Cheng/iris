export type TitleBarStyle = 'system' | 'macos' | 'windows';

/** Resolve the visual layout independently from the color theme. */
export function resolveTitleBarStyle(style: TitleBarStyle, platform: string): 'macos' | 'windows' {
  return style === 'system' ? (platform === 'darwin' ? 'macos' : 'windows') : style;
}

/** Native traffic lights use device-independent pixels, unaffected by page zoom. */
export function nativeTitleBarSpace(zoom: number): { width: number; minHeight: number } {
  return { width: 80 / zoom, minHeight: 40 / zoom };
}
