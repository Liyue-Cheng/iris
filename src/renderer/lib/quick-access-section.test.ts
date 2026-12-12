/** @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceQuickAccess } from '@shared/types';
import { QuickAccessSection } from '@renderer/components/lens/QuickAccessSection';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { lensPrefs } from '@renderer/stores/lens-prefs';
import { addQuickAccessPath, moveQuickAccessPath } from './quick-access-actions';
import { quickAccessDirKey, leftPanePrefs } from './left-pane-prefs';
import { clearNotifications, notify } from '@renderer/stores/notification-store';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));
vi.mock('@renderer/stores/notification-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/stores/notification-store')>();
  return { ...actual, notify: vi.fn(actual.notify) };
});
vi.mock('@renderer/stores/editor-store', () => ({ editorStore: {} }));
// Rows come from the project snapshot (issue 2026-12-02, follow-up finding
// 10): a rescan re-renders the section with the manifest as listed on "disk".
const project = vi.hoisted(() => ({ rescanScope: vi.fn() }));
vi.mock('@renderer/stores/project-store', () => ({ projectStore: project }));
vi.mock('./quick-access-actions', () => ({
  addQuickAccessPath: vi.fn(),
  quickAccessIdentity: vi.fn((workspacePath: string, entry: { storedPath: string; line: number }) => ({
    workspacePath, storedPath: entry.storedPath, line: entry.line,
  })),
  openQuickAccessPath: vi.fn(), pickQuickAccessPath: vi.fn(), removeQuickAccessPath: vi.fn(),
  revealQuickAccessPath: vi.fn(), moveQuickAccessPath: vi.fn(),
  listQuickAccessDir: vi.fn(async () => ({
    childPath: '', total: 1, truncated: false,
    children: [{ name: 'inner.md', childPath: 'inner.md', absolutePath: 'C:/dir/inner.md', kind: 'file' }],
  })),
}));

const empty: WorkspaceQuickAccess = {
  workspacePath: '.iris/child', manifestPath: '.iris/child/quick-access.txt',
  exists: false, entries: [], diagnostics: [],
};
const populated: WorkspaceQuickAccess = {
  ...empty, exists: true,
  entries: [{ name: 'file.txt', storedPath: 'C:/file.txt', absolutePath: 'C:/file.txt',
    kind: 'file', exists: true, line: 0, error: null }],
};
let host: HTMLDivElement;
let root: Root;
const resolvePath = vi.fn((file: File) => `C:/${file.name}`);

function region(): HTMLElement {
  return host.querySelector<HTMLElement>('[role="region"]')!;
}

function transfer(names: string[] = [], types = ['Files']): DataTransfer {
  return { types, files: names.map((name) => new File([], name)), dropEffect: 'none' } as unknown as DataTransfer;
}

function drag(type: string, dt: DataTransfer, target: EventTarget = region()): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: dt });
  target.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  clearNotifications();
  resolvePath.mockImplementation((file) => `C:/${file.name}`);
  vi.stubGlobal('api', { getPathForFile: resolvePath });
  projectScopeState.set({ root: 'C:/project', generation: 1 });
  lensPrefs.setFilter('');
  vi.mocked(addQuickAccessPath).mockReset().mockResolvedValue(populated.entries[0]!);
  project.rescanScope.mockReset().mockImplementation(async () => {
    root.render(createElement(QuickAccessSection, { quickAccess: populated }));
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(QuickAccessSection, { quickAccess: empty })));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearNotifications();
  projectScopeState.set(null);
  vi.unstubAllGlobals();
});

describe('External section and native file drops', () => {
  it('keeps the title and add control for a missing, empty or filtered manifest', async () => {
    expect(region()).not.toBeNull();
    expect(host.textContent).toContain('quickAccess.title');
    expect(host.textContent).toContain('quickAccess.dropHint');
    expect(host.querySelector('[aria-label="quickAccess.add"]')).not.toBeNull();
    await act(async () => root.render(createElement(QuickAccessSection, { quickAccess: { ...empty, exists: true } })));
    expect(region()).not.toBeNull();
    await act(async () => root.render(createElement(QuickAccessSection, { quickAccess: populated })));
    await act(async () => lensPrefs.setFilter('no-match'));
    expect(region()).not.toBeNull();
    expect(host.textContent).not.toContain('file.txt');
    await act(async () => root.render(createElement(QuickAccessSection, { quickAccess: empty })));
    expect(host.textContent).toContain('quickAccess.dropHint');
  });

  it('highlights a native drag with protected file data and keeps the highlight across children', async () => {
    const dt = transfer();
    const child = host.querySelector('button')!;
    await act(async () => { drag('dragenter', dt); });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('quickAccess.dropRelease');
    await act(async () => { drag('dragenter', dt, child); drag('dragleave', dt, child); });
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    await act(async () => { expect(drag('dragover', dt).defaultPrevented).toBe(true); });
    expect(dt.dropEffect).toBe('copy');
    await act(async () => { drag('dragleave', dt); });
    expect(host.querySelector('[role="status"]')).toBeNull();
    await act(async () => { drag('dragenter', dt); window.dispatchEvent(new Event('blur')); });
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('adds multiple files and directories once to the receiving workspace and refreshes rows', async () => {
    const dt = transfer(['file.txt', 'folder', 'file.txt']);
    await act(async () => { drag('dragenter', dt); });
    await act(async () => { expect(drag('drop', dt).defaultPrevented).toBe(true); });
    expect(addQuickAccessPath).toHaveBeenNthCalledWith(1, '.iris/child', 'C:/file.txt');
    expect(addQuickAccessPath).toHaveBeenNthCalledWith(2, '.iris/child', 'C:/folder');
    expect(addQuickAccessPath).toHaveBeenCalledTimes(2);
    expect(project.rescanScope).toHaveBeenCalledExactlyOnceWith({ root: 'C:/project', generation: 1 });
    expect(host.querySelector('[aria-label="C:/file.txt"]')).not.toBeNull();
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(region().getAttribute('aria-busy')).toBe('false');
  });

  it('accepts a drop on its collapsed header and opens the resulting list', async () => {
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="layout.collapse"]')!.click());
    expect(host.textContent).not.toContain('quickAccess.dropHint');
    await act(async () => { drag('drop', transfer(['file.txt']), host.querySelector('button')!); });
    expect(host.querySelector('[aria-label="C:/file.txt"]')).not.toBeNull();
  });

  it('ignores plain text, URLs and Iris outbound path drags', async () => {
    for (const type of ['text/plain', 'text/uri-list', 'application/x-iris-quick-access-path']) {
      await act(async () => {
        const dt = transfer([], [type]);
        expect(drag('dragenter', dt).defaultPrevented).toBe(false);
        expect(drag('drop', dt).defaultPrevented).toBe(false);
      });
    }
    expect(addQuickAccessPath).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('retains successful additions and reports unavailable paths and individual write failures', async () => {
    resolvePath.mockImplementation((file) => file.name === 'virtual' ? '' : `C:/${file.name}`);
    vi.mocked(addQuickAccessPath).mockRejectedValueOnce(new Error('write failed'));
    await act(async () => { drag('drop', transfer(['bad.txt', 'folder', 'virtual'])); });
    expect(addQuickAccessPath).toHaveBeenCalledTimes(2);
    expect(project.rescanScope).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      title: 'quickAccess.addFailed', message: expect.stringContaining('quickAccess.dropPathFailed'),
    }));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('write failed') }));
    expect(region().getAttribute('aria-busy')).toBe('false');
  });

  it('serializes a batch and refuses another drop while adding', async () => {
    let release!: () => void;
    vi.mocked(addQuickAccessPath).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve(populated.entries[0]!);
    }));
    await act(async () => { drag('drop', transfer(['file.txt', 'folder'])); });
    expect(region().getAttribute('aria-busy')).toBe('true');
    expect(addQuickAccessPath).toHaveBeenCalledTimes(1);
    await act(async () => {
      const dt = transfer(['ignored']);
      drag('dragover', dt);
      expect(dt.dropEffect).toBe('none');
      drag('drop', dt);
    });
    expect(addQuickAccessPath).toHaveBeenCalledTimes(1);
    await act(async () => release());
    expect(addQuickAccessPath).toHaveBeenCalledTimes(2);
    expect(region().getAttribute('aria-busy')).toBe('false');
  });

  it('stops a pending batch when the project changes', async () => {
    vi.mocked(addQuickAccessPath).mockImplementationOnce(async () => {
      projectScopeState.set({ root: 'C:/other-project', generation: 2 });
      return populated.entries[0]!;
    });
    await act(async () => { drag('drop', transfer(['file.txt', 'folder'])); });
    expect(addQuickAccessPath).toHaveBeenCalledTimes(1);
    expect(project.rescanScope).not.toHaveBeenCalled();
  });
});

describe('External rows follow the project snapshot (follow-up finding 10)', () => {
  it('a slow refresh after an add cannot overwrite a newer snapshot', async () => {
    let finishRescan!: () => void;
    project.rescanScope.mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishRescan = resolve;
    }));
    await act(async () => { drag('drop', transfer(['file.txt'])); });
    expect(project.rescanScope).toHaveBeenCalledTimes(1);
    // A newer snapshot (with a row added elsewhere) lands while the
    // add's refresh is still pending.
    const newer: WorkspaceQuickAccess = {
      ...populated,
      entries: [
        ...populated.entries,
        { name: 'newer.txt', storedPath: 'C:/newer.txt', absolutePath: 'C:/newer.txt', kind: 'file', exists: true, line: 1, error: null },
      ],
    };
    await act(async () => root.render(createElement(QuickAccessSection, { quickAccess: newer })));
    await act(async () => finishRescan());
    expect(host.querySelector('[aria-label="C:/newer.txt"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="C:/file.txt"]')).not.toBeNull();
    expect(project.rescanScope).toHaveBeenCalledTimes(1);
  });
});

describe('External reorder over an expanded directory', () => {
  const withDir: WorkspaceQuickAccess = {
    ...empty, exists: true,
    entries: [
      { name: 'dir', storedPath: 'C:/dir', absolutePath: 'C:/dir', kind: 'directory', exists: true, line: 0, error: null },
      { name: 'a.txt', storedPath: 'C:/a.txt', absolutePath: 'C:/a.txt', kind: 'file', exists: true, line: 1, error: null },
      { name: 'file.txt', storedPath: 'C:/file.txt', absolutePath: 'C:/file.txt', kind: 'file', exists: true, line: 2, error: null },
    ],
  };

  function orderTransfer(): DataTransfer {
    const data = new Map<string, string>();
    return {
      get types() { return [...data.keys()]; },
      files: [], dropEffect: 'none', effectAllowed: 'all',
      setData: (type: string, value: string) => { data.set(type, value); },
      getData: (type: string) => data.get(type) ?? '',
    } as unknown as DataTransfer;
  }

  beforeEach(async () => {
    leftPanePrefs.setQuickAccessDirOpen('C:/project', quickAccessDirKey('.iris/child', 'C:/dir', ''), true);
    await act(async () => root.render(createElement(QuickAccessSection, { quickAccess: withDir })));
  });

  afterEach(() => {
    leftPanePrefs.setQuickAccessDirOpen('C:/project', quickAccessDirKey('.iris/child', 'C:/dir', ''), false);
  });

  it('never draws a slot between a directory header and its own children', async () => {
    const header = host.querySelector<HTMLElement>('[aria-label="C:/dir"]')!;
    const child = host.querySelector<HTMLElement>('[aria-label="C:/dir/inner.md"]')!;
    const source = host.querySelector<HTMLElement>('[aria-label="C:/file.txt"]')!;
    expect(child).not.toBeNull();
    const dt = orderTransfer();
    await act(async () => { drag('dragstart', dt, source); });

    // Lower half of the expanded header used to draw an 'after' line right
    // under the header, above the children.
    vi.spyOn(header, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 20 } as DOMRect);
    const lowerHalf = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperties(lowerHalf, { dataTransfer: { value: dt }, clientY: { value: 18 } });
    await act(async () => { header.dispatchEvent(lowerHalf); });
    expect(lowerHalf.defaultPrevented).toBe(true);
    expect(host.querySelectorAll('[data-drop-indicator]')).toHaveLength(1);
    expect(host.querySelector('[data-drop-indicator]')!.getAttribute('data-drop-indicator')).toBe('before');

    // Over the children, the only slot is below the whole block.
    await act(async () => { drag('dragover', dt, child); });
    const line = host.querySelector('[data-drop-indicator]')!;
    expect(line.getAttribute('data-drop-indicator')).toBe('after');
    expect(line.parentElement!.contains(child)).toBe(true);

    // Leaving entry blocks (a gap in the section) clears the line.
    await act(async () => { drag('dragover', dt, region()); });
    expect(host.querySelector('[data-drop-indicator]')).toBeNull();

    await act(async () => { drag('drop', dt, child); });
    expect(moveQuickAccessPath).toHaveBeenCalledWith({
      source: { workspacePath: '.iris/child', storedPath: 'C:/file.txt', line: 2 },
      target: { line: 0, storedPath: 'C:/dir' },
      placement: 'after',
    });
  });
});
