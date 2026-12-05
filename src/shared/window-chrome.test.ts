import { describe, expect, it } from 'vitest';
import { nativeTitleBarSpace, resolveTitleBarStyle } from './window-chrome';

describe('title bar layout', () => {
  it.each(['darwin', 'win32', 'linux'])('resolves defaults and explicit overrides on %s', (platform) => {
    expect(resolveTitleBarStyle('system', platform)).toBe(platform === 'darwin' ? 'macos' : 'windows');
    expect(resolveTitleBarStyle('macos', platform)).toBe('macos');
    expect(resolveTitleBarStyle('windows', platform)).toBe('windows');
  });

  it.each([0.75, 1, 1.5])('reserves native button space at zoom %s', (zoom) => {
    const space = nativeTitleBarSpace(zoom);
    expect(space.width * zoom).toBeCloseTo(80);
    expect(space.minHeight * zoom).toBeCloseTo(40);
  });
});
