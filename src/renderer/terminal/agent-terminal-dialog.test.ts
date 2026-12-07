// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IrisAgentTerminalView } from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { AgentTerminalDialog } from '@renderer/components/agent/AgentTerminalDialog';
import { AgentWorkbenchDialog } from '@renderer/components/agent/AgentWorkbenchDialog';
import { TooltipProvider } from '@renderer/components/ui/tooltip';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { BrowserXtermAdapter } from './xterm-adapter';

// jsdom has no canvas metrics. Rendering pixels is covered by the Electron
// suite; deterministic character widths let the real xterm DOM renderer open.
vi.hoisted(() => {
  HTMLCanvasElement.prototype.getContext = (() => ({
    measureText: (text: string) => ({ width: text.length * 8 }),
    clearRect() {},
    fillRect() {},
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/i18n', () => ({ rendererI18n: { language: 'en' } }));
vi.mock('@renderer/stores/settings-store', () => ({
  useSettings: () => null,
  getSettings: () => ({ behavior: {}, appearance: {}, advanced: { terminalRenderer: 'dom' } }),
}));
// Keep the real dialog, terminal, search addon and input transport. Replay and
// layout are independent of the keyboard/search behavior checked here.
vi.mock('./replay-controller', () => ({
  TerminalReplayController: class {
    start = async (): Promise<void> => undefined;
    onOutput = (): void => undefined;
  },
}));
vi.mock('./viewport-controller', () => ({
  TerminalViewportController: class {
    observe = (): void => undefined;
    flushBeforeInput = (): void => undefined;
    dispose = (): void => undefined;
  },
}));

const terminal: IrisAgentTerminalView = {
  id: 'terminal-1', toolActivityId: 'activity-1', command: 'pwsh', cwd: 'C:/project',
  revealed: true, state: 'running', startedAt: 0, userInput: true,
};
let host: HTMLDivElement;
let root: Root;
let adapter: BrowserXtermAdapter;
const close = vi.fn();
const invoke = vi.fn();

async function press(target: Element, key: string, options: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  });
}

async function searchFor(text: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('[role="search"] input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }));
  vi.stubGlobal('api', { windowsBuild: null, invoke, on: () => () => undefined });
  invoke.mockReset().mockResolvedValue(undefined);
  close.mockReset();
  const open = BrowserXtermAdapter.prototype.open;
  vi.spyOn(BrowserXtermAdapter.prototype, 'open').mockImplementation(function (this: BrowserXtermAdapter, host) {
    adapter = this;
    open.call(this, host);
  });
  projectScopeState.set({ root: 'C:/project', generation: 7 });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(TooltipProvider, null,
    createElement(AgentTerminalDialog, { sessionId: 'agent-1', terminal, onClose: close }))));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  projectScopeState.set(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Agent terminal dialog keyboard and search', () => {
  it('delivers Escape to the terminal without closing its dialog', async () => {
    adapter.terminal.focus();
    const textarea = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    await press(textarea, 'Escape', { keyCode: 27 });
    expect(close).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith(CHANNELS.IRIS_AGENT_TERMINAL_INPUT,
      expect.objectContaining({ data: '\x1b' }));
  });

  it('reports actual search matches and enables navigation', async () => {
    await new Promise<void>((resolve) => adapter.terminal.write('needle one\r\nneedle two\r\n', resolve));
    await press(document.querySelector('.xterm-helper-textarea')!, 'f', { ctrlKey: true, keyCode: 70 });
    await searchFor('needle');
    expect(document.querySelector('[role="search"]')!.textContent).toContain('1/2');
    const next = document.querySelector<HTMLButtonElement>('[aria-label="terminal.nextAria"]')!;
    expect(next.disabled).toBe(false);
    await act(async () => next.click());
    expect(document.querySelector('[role="search"]')!.textContent).toContain('2/2');
    expect(adapter.terminal.getSelection()).toBe('needle');
    await searchFor('absent');
    expect(document.querySelector('[role="search"]')!.textContent).toContain('common.noMatches');
    expect(next.disabled).toBe(true);
    await searchFor('');
    expect(document.querySelector('[role="search"]')!.textContent).toBe('-');
    expect(next.disabled).toBe(true);
    await searchFor('needle');
    expect(document.querySelector('[role="search"]')!.textContent).toContain('1/2');
    expect(next.disabled).toBe(false);
  });

  it('closes search on Escape and returns focus to the terminal without closing the dialog', async () => {
    await press(document.querySelector('.xterm-helper-textarea')!, 'f', { ctrlKey: true, keyCode: 70 });
    const input = document.querySelector<HTMLInputElement>('[role="search"] input')!;
    input.focus();
    await press(input, 'Escape', { keyCode: 27 });
    expect(document.querySelector('[role="search"]')).toBeNull();
    expect(document.activeElement?.classList.contains('xterm-helper-textarea')).toBe(true);
    expect(close).not.toHaveBeenCalled();
  });

  it('refreshes match counts when case sensitivity changes and still navigates results', async () => {
    await new Promise<void>((resolve) => adapter.terminal.write('needle one\r\nneedle two\r\nNEEDLE three\r\n', resolve));
    await press(document.querySelector('.xterm-helper-textarea')!, 'f', { ctrlKey: true, keyCode: 70 });
    await searchFor('needle');
    const results = (): string => document.querySelector('[role="search"]')!.textContent!;
    const toggle = document.querySelector<HTMLButtonElement>('[aria-label="terminal.matchCase"]')!;
    const next = document.querySelector<HTMLButtonElement>('[aria-label="terminal.nextAria"]')!;
    const previous = document.querySelector<HTMLButtonElement>('[aria-label="terminal.previousAria"]')!;
    expect(results()).toMatch(/\d\/3/);
    await act(async () => toggle.click());
    expect(results()).toMatch(/[12]\/2/);
    const sensitivePosition = results();
    await act(async () => next.click());
    expect(results()).not.toBe(sensitivePosition);
    expect(results()).toMatch(/[12]\/2/);
    expect(adapter.terminal.getSelection()).toBe('needle');
    await act(async () => previous.click());
    expect(results()).toBe(sensitivePosition);
    await act(async () => toggle.click());
    expect(results()).toMatch(/\d\/3/);
    const insensitivePosition = results();
    await act(async () => next.click());
    expect(results()).not.toBe(insensitivePosition);
    expect(results()).toMatch(/\d\/3/);
  });

  it('keeps the dialog close button working', async () => {
    const button = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent === 'common.close')!;
    await act(async () => button.click());
    expect(close).toHaveBeenCalledOnce();
  });

  it('preserves Escape dismissal for non-terminal workbench dialogs', async () => {
    await act(async () => root.render(createElement(AgentWorkbenchDialog, {
      icon: null, title: 'Task', titleLabel: 'Task', onClose: close,
      children: createElement('input', { 'data-task-input': true }),
    })));
    await press(document.querySelector('[data-task-input]')!, 'Escape', { keyCode: 27 });
    expect(close).toHaveBeenCalledOnce();
  });
});
