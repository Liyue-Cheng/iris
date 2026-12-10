// @vitest-environment jsdom
// Real dialog/checkbox state and handlers; only the shell and IPC are stubbed.
import { act, createElement, Fragment, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilenamePreview } from '@shared/filename-maintenance';
import {
  FilenameMaintenanceDialog,
  openFilenameMaintenance,
} from '@renderer/components/settings/FilenameMaintenanceDialog';

const mocks = vi.hoisted(() => ({
  scope: { root: 'E:/checkbox-ui-fixture', generation: 71 },
  dispatch: vi.fn(),
  flush: vi.fn(),
  beginMove: vi.fn(),
  followMoved: vi.fn(),
  settleOp: vi.fn(),
}));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: mocks.dispatch } }));
vi.mock('@renderer/stores/editor-store', () => ({ editorStore: { flushBeforeSwitch: mocks.flush } }));
vi.mock('@renderer/stores/project-store', () => ({
  projectStore: {
    actionScope: () => mocks.scope,
    isActionCurrent: (scope: unknown) => scope === mocks.scope,
    beginMoveTransaction: mocks.beginMove,
    followMovedDocs: mocks.followMoved,
    settleOp: mocks.settleOp,
  },
  useProject: () => ({ scope: mocks.scope, phase: 'ready', scan: { workspaces: [] } }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, options?: { count?: number }) =>
    key === 'maintenance.apply' ? `Apply ${options?.count}` : key,
}) }));
vi.mock('@renderer/components/settings/primitives', () => ({ PanelHeader: () => null }));
vi.mock('@renderer/components/ui/dialog', () => {
  const block = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  return {
    Dialog: ({ children, open }: { children?: ReactNode; open: boolean }) => open ? createElement(Fragment, null, children) : null,
    DialogContent: ({ children }: { children?: ReactNode }) => createElement('section', { role: 'dialog' }, children),
    DialogDescription: block, DialogFooter: block, DialogHeader: block, DialogTitle: block,
  };
});
vi.mock('@renderer/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children),
  TooltipTrigger: ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children),
  TooltipContent: () => null,
}));

const paths = [
  '.iris/default/status/a.md',
  '.iris/default/status/b.md',
  '.iris/default/status/c.md',
] as const;
function preview(id = 'preview-1', marker?: string): FilenamePreview {
  return {
    id, git: 'clean', unscanned: [],
    proposals: paths.map((from, index) => ({
      from, to: from.replace('.md', '-renamed.md'), title: `Title ${index}`,
      fallback: false, conflict: false, references: 0,
    })),
    files: marker ? [{ from: marker, to: marker, references: [] }] : [],
  };
}
function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
type PendingRequest = ReturnType<typeof deferred> & { command: string; payload: Record<string, unknown> };
let requests: PendingRequest[];
let host: HTMLDivElement;
let root: Root;
let animationFrames: Map<number, FrameRequestCallback>;
let nextFrameId: number;
let pageHidden: boolean;

function requestAt(index: number): PendingRequest {
  const request = requests[index];
  if (!request) throw new Error(`Missing request: ${index}`);
  return request;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  pageHidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => pageHidden);
  vi.clearAllMocks();
  animationFrames = new Map();
  nextFrameId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = ++nextFrameId;
    animationFrames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => animationFrames.delete(id));
  requests = [];
  mocks.flush.mockResolvedValue(true);
  mocks.beginMove.mockReturnValue('move-1');
  mocks.followMoved.mockResolvedValue(undefined);
  mocks.dispatch.mockImplementation((command: string, payload: Record<string, unknown>) => {
    const request = { command, payload, ...deferred() };
    requests.push(request);
    return request.promise;
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function button(text: string): HTMLButtonElement {
  const result = [...host.querySelectorAll('button')].find((item) => item.textContent === text);
  if (!result) throw new Error(`Missing button: ${text}`);
  return result;
}
function apply(): HTMLButtonElement {
  const result = [...host.querySelectorAll('button')].find((item) => item.textContent?.startsWith('Apply '));
  if (!result) throw new Error('Missing apply button');
  return result;
}
function checkbox(path: string): HTMLInputElement {
  const result = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    .find((item) => item.getAttribute('aria-label') === path);
  if (!result) throw new Error(`Missing checkbox: ${path}`);
  return result;
}
function selected(): string[] { return paths.filter((path) => checkbox(path).checked); }
function expectInteractive(): void {
  expect([...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every((input) => !input.disabled)).toBe(true);
}
function expectLocked(): void {
  expect([...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every((input) => input.disabled)).toBe(true);
  expect(apply().disabled).toBe(true);
  expect(button('maintenance.refresh').disabled).toBe(true);
  expect(button('common.close').disabled).toBe(true);
}
async function click(element: HTMLElement): Promise<void> { await act(async () => element.click()); }
async function paintFrame(): Promise<void> {
  await act(async () => {
    const callbacks = [...animationFrames.values()];
    animationFrames.clear();
    for (const callback of callbacks) callback(performance.now());
  });
}
async function finishPainting(): Promise<void> {
  await paintFrame();
  await paintFrame();
}
async function open(): Promise<void> {
  await act(async () => {
    openFilenameMaintenance();
    root.render(createElement(FilenameMaintenanceDialog));
  });
  expect(requests).toHaveLength(1);
  expect(requestAt(0).command).toBe('filenames.preview');
}
async function ready(): Promise<void> {
  await open();
  await act(async () => requestAt(0).resolve(preview()));
  await finishPainting();
  expect(selected()).toEqual(paths);
  expect(apply().disabled).toBe(false);
}

describe('filename selection preview', () => {
  it('dispatches immediately, holds the old selection, and unlocks only after the committed result has painted', async () => {
    await ready();
    await click(checkbox(paths[1]));
    expect(requests).toHaveLength(2); // no debounce before computation starts
    expect(requestAt(1).payload).toMatchObject({ id: 'preview-1', selected: [paths[0], paths[2]] });
    expect(selected()).toEqual(paths);
    expect(checkbox('maintenance.selectAll').indeterminate).toBe(false);
    expectLocked();
    await click(apply());
    expect(requests.every((request) => request.command !== 'filenames.apply')).toBe(true);

    await act(async () => requestAt(1).resolve(preview('preview-1', 'updated-preview.md')));
    expect(host.textContent).toContain('updated-preview.md');
    expect(selected()).toEqual([paths[0], paths[2]]);
    expect(checkbox('maintenance.selectAll').indeterminate).toBe(true);
    expectLocked();
    await paintFrame();
    expectLocked();
    await paintFrame();
    expectInteractive();
    expect(apply().disabled).toBe(false);
  });

  it('ignores repeated row, select-all, refresh and close clicks while an operation is pending', async () => {
    await ready();
    await click(checkbox(paths[1]));
    await click(checkbox(paths[2]));
    await click(checkbox(paths[1]));
    await click(checkbox('maintenance.selectAll'));
    await click(button('maintenance.refresh'));
    await click(button('common.close'));
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(selected()).toEqual(paths);
    expect(requests).toHaveLength(2);
    expectLocked();

    await act(async () => requestAt(1).resolve(preview()));
    await finishPainting();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(requests).toHaveLength(2); // busy clicks must not become deferred work
    expect(selected()).toEqual([paths[0], paths[2]]);
    expectInteractive();
  });

  it('holds the old select-all state until the unselected preview is ready', async () => {
    await ready();
    await click(checkbox('maintenance.selectAll'));
    expect(requests).toHaveLength(2);
    expect(requestAt(1).payload.selected).toEqual([]);
    expect(selected()).toEqual(paths);
    expectLocked();
    await act(async () => requestAt(1).resolve(preview()));
    expect(selected()).toEqual([]);
    expectLocked();
    await finishPainting();
    expectInteractive();
    expect(apply().disabled).toBe(true);
  });

  it('keeps the prior selection on failure, then requires a successful refresh before applying', async () => {
    await ready();
    await click(checkbox(paths[1]));
    await act(async () => requestAt(1).reject(new Error('selection preview failed')));
    expect(selected()).toEqual(paths);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('selection preview failed');
    expectInteractive();
    expect(apply().disabled).toBe(true);

    await click(button('maintenance.refresh'));
    expect(requests).toHaveLength(3);
    expect(requestAt(2).payload).not.toHaveProperty('selected');
    expect(requestAt(2).payload).not.toHaveProperty('id');
    expectLocked();
    await act(async () => requestAt(2).resolve(preview('preview-refreshed')));
    await finishPainting();
    expect(selected()).toEqual(paths);
    expectInteractive();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(apply().disabled).toBe(false);
  });

  it.each(['success', 'failure'] as const)('ignores a stale %s from an unmounted dialog after another dialog opens', async (outcome) => {
    await ready();
    await click(checkbox(paths[1]));
    await act(async () => root.render(null));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => {
      openFilenameMaintenance();
      root.render(createElement(FilenameMaintenanceDialog));
    });
    expect(requests).toHaveLength(3);
    await act(async () => requestAt(2).resolve(preview('new-dialog', 'new-dialog.md')));
    await finishPainting();
    await act(async () => {
      if (outcome === 'success') requestAt(1).resolve(preview('preview-1', 'closed-dialog.md'));
      else requestAt(1).reject(new Error('closed-dialog failure'));
    });
    await finishPainting();
    expect(host.textContent).toContain('new-dialog.md');
    expect(host.textContent).not.toContain('closed-dialog.md');
    expect(host.textContent).not.toContain('closed-dialog failure');
    expect(selected()).toEqual(paths);
    expect(apply().disabled).toBe(false);
  });

  it.each(['already hidden', 'hidden after commit'] as const)('does not wait for suspended paint callbacks when the document is %s', async (when) => {
    await ready();
    await click(checkbox(paths[1]));
    if (when === 'already hidden') pageHidden = true;
    await act(async () => requestAt(1).resolve(preview()));
    if (when === 'hidden after commit') {
      expectLocked();
      expect(animationFrames.size).toBeGreaterThan(0);
      pageHidden = true;
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    }
    expectInteractive();
    expect(selected()).toEqual([paths[0], paths[2]]);
    expect(apply().disabled).toBe(false);
    expect(animationFrames.size).toBe(0);
  });

  it('cancels pending paint callbacks on unmount without unlocking a replacement dialog', async () => {
    await ready();
    await click(checkbox(paths[1]));
    await act(async () => requestAt(1).resolve(preview()));
    expectLocked();
    expect(animationFrames.size).toBeGreaterThan(0);
    await act(async () => root.render(null));
    expect(animationFrames.size).toBe(0);
    await act(async () => {
      openFilenameMaintenance();
      root.render(createElement(FilenameMaintenanceDialog));
    });
    await finishPainting();
    expect(button('common.close').disabled).toBe(true);
    expect(requests).toHaveLength(3);
    await act(async () => requestAt(2).resolve(preview('replacement')));
    expectInteractive();
    expect(selected()).toEqual(paths);
    expect(apply().disabled).toBe(false);
  });

  it('locks initial loading and applying, and submits the exact verified selection', async () => {
    await open();
    expect(button('common.close').disabled).toBe(true);
    expect(apply().disabled).toBe(true);
    await act(async () => requestAt(0).resolve(preview()));
    await finishPainting();
    await click(checkbox(paths[1]));
    await act(async () => requestAt(1).resolve(preview()));
    await finishPainting();
    await click(apply());
    expect(requests).toHaveLength(3);
    expect(requestAt(2).command).toBe('filenames.apply');
    expect(requestAt(2).payload).toMatchObject({ id: 'preview-1', selected: [paths[0], paths[2]] });
    expect(checkbox(paths[0]).disabled).toBe(true);
    expect(button('common.close').disabled).toBe(true);
    await act(async () => requestAt(2).resolve({ moves: [], rewrittenFiles: 0, rewrittenReferences: 0, skipped: [] }));
    expect(mocks.followMoved).toHaveBeenCalledWith(mocks.scope, []);
    expect(mocks.settleOp).toHaveBeenCalledWith('move-1', 'success');
  });

  it('requires a full refresh after rejected application and revalidates retained choices without selecting new rows', async () => {
    await ready();
    await click(checkbox(paths[1]));
    await act(async () => requestAt(1).resolve(preview()));
    await finishPainting();
    await click(apply());
    await act(async () => requestAt(2).reject(new Error('Files changed. Refresh the preview before applying.')));
    expect(selected()).toEqual([paths[0], paths[2]]);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Refresh the preview');
    expect(apply().disabled).toBe(true);
    expect(checkbox(paths[0]).disabled).toBe(true);
    expect(button('maintenance.refresh').disabled).toBe(false);
    await click(checkbox(paths[1]));
    await click(apply());
    expect(requests).toHaveLength(3);
    expect(mocks.settleOp).toHaveBeenCalledWith('move-1', 'failure');

    await click(button('maintenance.refresh'));
    expect(requestAt(3).payload).not.toHaveProperty('id');
    expect(requestAt(3).payload).not.toHaveProperty('selected');
    const refreshed = preview('new-plan', 'all-candidates.md');
    const newPath = '.iris/default/status/new.md';
    refreshed.proposals.push({ ...refreshed.proposals[0]!, from: newPath, to: newPath.replace('.md', '-renamed.md') });
    await act(async () => requestAt(3).resolve(refreshed));
    expect(apply().disabled).toBe(true);
    expect(requestAt(4).payload).toMatchObject({ id: 'new-plan', selected: [paths[0], paths[2]] });
    expect(host.textContent).not.toContain('all-candidates.md');
    await act(async () => requestAt(4).resolve({ ...refreshed, files: [] }));
    expect(selected()).toEqual([paths[0], paths[2]]);
    expect(checkbox(newPath).checked).toBe(false);
    expect(apply().disabled).toBe(false);
    expectInteractive();
    await click(apply());
    expect(requestAt(5).payload).toMatchObject({ id: 'new-plan', selected: [paths[0], paths[2]] });
  });
});
