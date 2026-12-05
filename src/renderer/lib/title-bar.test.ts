// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TitleBarStyle } from '@shared/window-chrome';
import { CHANNELS } from '@shared/protocol';
import { TitleBar } from '@renderer/components/layout/TitleBar';
import { TooltipProvider } from '@renderer/components/ui/tooltip';

const state = vi.hoisted(() => ({
  settings: { appearance: { theme: 'paper', paneStyle: 'layered', titleBarStyle: 'system' as TitleBarStyle, uiZoom: 1 } },
  invoke: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/stores/settings-store', () => ({ useSettings: () => state.settings }));
vi.mock('@renderer/stores/project-store', () => ({ useProject: () => ({ phase: 'idle' }) }));
vi.mock('@renderer/components/settings/SettingsDialog', () => ({ openSettings: vi.fn() }));
vi.mock('@renderer/components/ui/health-dialog', () => ({ openHealthDialog: vi.fn() }));
vi.mock('@renderer/components/ui/health-indicator', () => ({ HealthIndicator: () => null }));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: vi.fn() } }));
vi.mock('@renderer/lib/action-runtime', () => ({
  attemptAction: async (action: () => Promise<unknown>) => ({ status: 'ok', value: await action() }),
  runUserAction: (_options: unknown, action: () => Promise<unknown>) => action(),
}));

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.settings = { appearance: { theme: 'paper', paneStyle: 'layered', titleBarStyle: 'system', uiZoom: 1 } };
  state.invoke.mockReset().mockResolvedValue(false);
  Object.assign(window, { api: { platform: 'win32', invoke: state.invoke, on: () => () => {} } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render(): Promise<void> {
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(TitleBar))));
}
function controls(): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-label^="layout."]'));
}

it('uses native macOS controls without duplicate web buttons and reserves zoom-safe space', async () => {
  window.api.platform = 'darwin';
  state.settings.appearance.uiZoom = 0.75;
  await render();
  expect(controls()).toHaveLength(0);
  const spacer = host.querySelector<HTMLElement>('span[aria-hidden="true"]')!;
  expect(parseFloat(spacer.style.width) * 0.75).toBeCloseTo(80);
  state.settings.appearance.titleBarStyle = 'windows';
  await render();
  expect(controls().map((button) => button.getAttribute('aria-label'))).toEqual(['layout.minimize', 'layout.maximize', 'layout.closeWindow']);
});

it('switches Windows to macOS order with matching keyboard order and routes actions', async () => {
  await render();
  expect(controls().map((button) => button.getAttribute('aria-label'))).toEqual(['layout.minimize', 'layout.maximize', 'layout.closeWindow']);
  state.settings.appearance.titleBarStyle = 'macos';
  await render();
  expect(controls().map((button) => button.getAttribute('aria-label'))).toEqual(['layout.closeWindow', 'layout.minimize', 'layout.maximize']);
  state.invoke.mockClear();
  for (const button of controls()) await act(async () => button.click());
  expect(state.invoke.mock.calls.map(([channel]) => channel)).toEqual([CHANNELS.WINDOW_CLOSE, CHANNELS.WINDOW_MINIMIZE, CHANNELS.WINDOW_MAXIMIZE_TOGGLE]);
});
