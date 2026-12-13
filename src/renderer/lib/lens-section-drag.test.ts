/** @vitest-environment jsdom */
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocType, IrisDoc, IrisWorkspace } from '@shared/types';
import { LensTree } from '@renderer/components/lens/LensTree';
import { TooltipProvider } from '@renderer/components/ui/tooltip';
import { lensPrefs } from '@renderer/stores/lens-prefs';
import { leftPanePrefs } from './left-pane-prefs';
import { droppableSectionDrag, endLensDrag, lensDropHoverKey } from './lens-drag';
import { moveDocToSection, reorderSections } from './section-actions';

const project = vi.hoisted(() => ({ root: 'C:/lens-drag-test', generation: 1 }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en-US' } }),
}));
vi.mock('@renderer/stores/project-store', () => ({
  useProject: () => ({ view: { kind: 'root' }, scope: { ...project } }),
  projectStore: {},
}));
vi.mock('./section-actions', () => ({
  createSection: vi.fn(), renameSection: vi.fn(), deleteSection: vi.fn(),
  reorderSections: vi.fn().mockResolvedValue(true), moveDocToSection: vi.fn().mockResolvedValue(true),
}));
vi.mock('@renderer/stores/settings-store', () => ({
  useSettings: () => ({ agents: [], experimental: { irisAgent: false } }),
}));
vi.mock('@renderer/stores/session-view-store', () => ({
  sessionViewStore: { select: vi.fn() }, useSelectedSessionView: () => null,
}));
vi.mock('@renderer/lib/session-projection', () => ({
  useSessionProjections: () => [],
  useSessionProjectionState: () => ({ projections: [], terminalSessions: [], agentSessions: [] }),
  aggregateSessionBadge: () => null,
  sessionProjectionAnchorKey: () => null,
}));
vi.mock('./session-actions', () => ({ openWorkspaceSession: vi.fn() }));
vi.mock('./iris-agent-actions', () => ({ openIrisAgent: vi.fn() }));
vi.mock('./session-projection-actions', () => ({ closeProjectedSession: vi.fn() }));
vi.mock('./shell-actions', () => ({ openProjectItem: vi.fn(), revealProjectItem: vi.fn() }));
vi.mock('./clipboard', () => ({ writeClipboardText: vi.fn() }));
vi.mock('@renderer/components/layout/RightPane', () => ({ LauncherMenuItems: () => null }));
vi.mock('@renderer/components/lens/QuickAccessSection', () => ({ QuickAccessSection: () => null }));
vi.mock('@renderer/components/doc/CreateDocDialog', () => ({ openCreateDialog: vi.fn() }));
vi.mock('@renderer/components/doc/DocContextMenu', () => ({
  DocContextMenu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@renderer/components/project/CreateWorkspaceDialog', () => ({ CreateWorkspaceDialog: () => null }));

const ws = '.iris/default';
const paths = ['a', 'a/x', 'a/y', 'b', 'b/x', 'b/y', 'c'];
function doc(sectionPath: string): IrisDoc {
  return {
    path: `${ws}/issue/${sectionPath}/doc.md`, name: 'doc.md', type: 'issue', workspacePath: ws,
    sectionPath, title: null, status: 'Todo', frontmatter: null, frontmatterBroken: false, todos: [], mtimeMs: 0,
  };
}
function workspace(sectionPaths = paths, workspacePath = ws, type: DocType = 'issue'): IrisWorkspace {
  return {
    path: workspacePath, name: workspacePath, isDefault: workspacePath === ws,
    sections: sectionPaths.map((path) => ({ path, type, rank: null })),
    docs: workspacePath === ws && type === 'issue' ? [doc('a'), doc('b')] : [],
    quickAccess: { workspacePath, manifestPath: `${workspacePath}/quick-access.txt`, exists: false, entries: [], diagnostics: [] },
  };
}
let host: HTMLDivElement;
let root: Root;
let dt: DataTransfer;

function element(selector: string): HTMLElement {
  const found = host.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Missing element ${selector}`);
  return found;
}
function row(path: string): HTMLElement { return element(`[data-section-path="${path}"]`); }
function indicator(): HTMLElement | null { return host.querySelector('[data-section-drop-side]'); }
async function render(workspaces = [workspace()]): Promise<void> {
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(LensTree, { workspaces }))));
  // Header [100, 120], contents below. Assert placement using the header even
  // when the event bubbles from a descendant with different geometry.
  for (const header of host.querySelectorAll<HTMLElement>('[data-section-path]')) {
    header.getBoundingClientRect = () => ({ top: 100, height: 20 } as DOMRect);
  }
}
async function drag(target: HTMLElement, type: string, clientY = 105, relatedTarget: EventTarget | null = null): Promise<Event> {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, relatedTarget });
  Object.defineProperty(event, 'dataTransfer', { value: dt });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  project.generation++;
  lensPrefs.setFilter('');
  for (const path of paths) leftPanePrefs.setSectionOpen(project.root, ws, 'issue', path, true);
  const data = new Map<string, string>();
  dt = {
    effectAllowed: 'all', dropEffect: 'none', files: [],
    get types() { return [...data.keys()]; },
    setData: (key: string, value: string) => { data.set(key, value); },
    getData: (key: string) => data.get(key) ?? '',
  } as unknown as DataTransfer;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await render();
});
afterEach(async () => {
  await act(async () => { root.unmount(); endLensDrag(); });
  host.remove();
});

describe('section drag through LensTree DOM events', () => {
  it('puts the after indicator below the entire expanded subtree and commits that order once', async () => {
    await drag(row('a'), 'dragstart');
    expect(dt.getData('application/x-iris-section')).toBe(`${ws}/issue/a`);
    await drag(row('b'), 'dragover', 115);
    const line = indicator();
    expect(line?.dataset.sectionDropSide).toBe('after');
    expect(line?.parentElement).toBe(element('[data-section-block="b"]'));
    expect(line?.classList.contains('-bottom-px')).toBe(true);
    expect(row('b').contains(line)).toBe(false);
    expect(dt.dropEffect).toBe('move');
    await drag(row('b'), 'drop', 115);
    expect(reorderSections).toHaveBeenCalledExactlyOnceWith({
      workspacePath: ws, type: 'issue', parentPath: '', names: ['b', 'a', 'c'],
    });
    expect(moveDocToSection).not.toHaveBeenCalled();
    expect(indicator()).toBeNull();
    await drag(row('a'), 'dragend');
    expect(reorderSections).toHaveBeenCalledTimes(1);
  });

  it('places before at the top of the block using events from header controls', async () => {
    await drag(row('c'), 'dragstart');
    await drag(row('a').querySelector('button')!, 'dragover', 105);
    expect(indicator()?.dataset.sectionDropSide).toBe('before');
    expect(indicator()?.classList.contains('-top-px')).toBe(true);
    await drag(row('a'), 'drop', 105);
    expect(reorderSections).toHaveBeenCalledWith(expect.objectContaining({ names: ['c', 'a', 'b'] }));
  });

  it.each(['a/x', 'a/y'])('uses the ancestor sibling slot over expanded descendant %s', async (path) => {
    await drag(row('c'), 'dragstart');
    await drag(row(path), 'dragover', 150);
    expect(indicator()?.parentElement?.dataset.sectionBlock).toBe('a');
    expect(indicator()?.dataset.sectionDropSide).toBe('after');
    expect(host.querySelectorAll('[data-section-drop-side]')).toHaveLength(1);
    await drag(row(path), 'drop', 150);
    expect(reorderSections).toHaveBeenCalledExactlyOnceWith({
      workspacePath: ws, type: 'issue', parentPath: '', names: ['a', 'c', 'b'],
    });
  });

  it('accepts a sibling slot over documents inside an expanded section', async () => {
    await drag(row('c'), 'dragstart');
    const documentRow = element(`button[aria-label="${ws}/issue/a/doc.md"]`);
    await drag(documentRow, 'dragover', 150);
    expect(indicator()?.parentElement?.dataset.sectionBlock).toBe('a');
    await drag(documentRow, 'drop', 150);
    expect(reorderSections).toHaveBeenCalledWith(expect.objectContaining({ names: ['a', 'c', 'b'] }));
    expect(moveDocToSection).not.toHaveBeenCalled();
  });

  it.each([['a', 'b', 105], ['b', 'a', 115], ['a', 'a', 115], ['a', 'a/x', 150]] as const)(
    'does not show or submit an unchanged/self-subtree move: %s to %s', async (source, target, y) => {
      await drag(row(source), 'dragstart');
      await drag(row(target), 'dragover', y);
      expect(indicator()).toBeNull();
      await drag(row(target), 'drop', y);
      expect(reorderSections).not.toHaveBeenCalled();
    },
  );

  it('clears the previous valid line on reaching a no-op slot', async () => {
    await drag(row('a'), 'dragstart');
    await drag(row('b'), 'dragover', 115);
    expect(indicator()).not.toBeNull();
    await drag(row('b'), 'dragover', 105);
    expect(indicator()).toBeNull();
    expect(dt.dropEffect).toBe('none');
  });

  it('reorders nested siblings without also reordering their parent', async () => {
    await drag(row('a/x'), 'dragstart');
    await drag(row('a/y'), 'dragover', 115);
    expect(indicator()?.parentElement?.dataset.sectionBlock).toBe('a/y');
    expect(indicator()?.style.left).toBe('10px');
    await drag(row('a/y'), 'drop', 115);
    expect(reorderSections).toHaveBeenCalledExactlyOnceWith({
      workspacePath: ws, type: 'issue', parentPath: 'a', names: ['y', 'x'],
    });
  });

  it('rejects cross-parent moves and clears an earlier valid nested slot', async () => {
    await drag(row('a/x'), 'dragstart');
    await drag(row('a/y'), 'dragover', 115);
    expect(indicator()).not.toBeNull();
    await drag(row('b/y'), 'dragover', 115);
    expect(indicator()).toBeNull();
    await drag(row('b/y'), 'drop', 115);
    expect(reorderSections).not.toHaveBeenCalled();
  });

  it('rejects cross-type and cross-workspace moves', async () => {
    leftPanePrefs.setWorkspaceOpen(project.root, '.iris/other', false, true);
    const own = workspace();
    own.sections.push({ path: 'report-group', type: 'report', rank: null });
    await render([own, workspace(['other-group'], '.iris/other')]);
    for (const target of ['report-group', 'other-group']) {
      await drag(row('a'), 'dragstart');
      await drag(row(target), 'dragover');
      expect(indicator()).toBeNull();
      await drag(row(target), 'drop');
      expect(reorderSections).not.toHaveBeenCalled();
    }
  });

  it('uses the same two slots for a collapsed section', async () => {
    await act(async () => leftPanePrefs.setSectionOpen(project.root, ws, 'issue', 'b', false));
    expect(host.querySelector('[data-section-path="b/x"]')).toBeNull();
    await drag(row('a'), 'dragstart');
    await drag(row('b'), 'dragover', 115);
    expect(indicator()?.dataset.sectionDropSide).toBe('after');
    await drag(row('b'), 'drop', 115);
    expect(reorderSections).toHaveBeenCalledWith(expect.objectContaining({ names: ['b', 'a', 'c'] }));
  });

  it('cancels when filtering changes mid-drag, even if both rows remain visible', async () => {
    await drag(row('a/x'), 'dragstart');
    await drag(row('a/y'), 'dragover', 115);
    await act(async () => lensPrefs.setFilter('a'));
    expect(row('a/x').draggable).toBe(false);
    expect(indicator()).toBeNull();
    await drag(row('a/y'), 'drop', 115);
    expect(reorderSections).not.toHaveBeenCalled();
    expect((await drag(row('a/x'), 'dragstart')).defaultPrevented).toBe(true);
  });

  it('cancels when the project generation changes', async () => {
    await drag(row('a'), 'dragstart');
    await drag(row('b'), 'dragover', 115);
    project.generation++;
    await render();
    expect(indicator()).toBeNull();
    await drag(row('b'), 'drop', 115);
    expect(reorderSections).not.toHaveBeenCalled();
  });

  it('cancels when a refresh removes the source', async () => {
    await drag(row('c'), 'dragstart');
    await drag(row('a'), 'dragover');
    await render([workspace(paths.filter((path) => path !== 'c'))]);
    expect(indicator()).toBeNull();
    await drag(row('a'), 'drop');
    expect(reorderSections).not.toHaveBeenCalled();
  });

  it('clears an unmounted target while retaining the source for another slot', async () => {
    await drag(row('a'), 'dragstart');
    await drag(row('c'), 'dragover');
    await render([workspace(paths.filter((path) => path !== 'c'))]);
    expect(lensDropHoverKey()).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).not.toBeNull();
    await drag(row('b'), 'dragover', 115);
    expect(indicator()).not.toBeNull();
  });

  it('withdraws a slot that becomes a no-op after a scan changes the sibling order', async () => {
    await drag(row('a'), 'dragstart');
    await drag(row('b'), 'dragover', 115);
    expect(indicator()).not.toBeNull();
    const next = workspace();
    next.sections = next.sections.map((section) => ({
      ...section, rank: section.path === 'b' ? 0 : section.path === 'a' ? 1 : null,
    }));
    await render([next]);
    expect(indicator()).toBeNull();
    await drag(row('b'), 'drop', 115);
    expect(reorderSections).not.toHaveBeenCalled();
  });

  it('clears the line on Escape and never submits the cancelled gesture', async () => {
    await drag(row('a'), 'dragstart');
    await drag(row('b'), 'dragover', 115);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(indicator()).toBeNull();
    await drag(row('b'), 'drop', 115);
    expect(reorderSections).not.toHaveBeenCalled();
  });

  it('preserves document move highlighting and can move a document to the type root', async () => {
    const documentRow = element(`button[aria-label="${ws}/issue/a/doc.md"]`);
    await drag(documentRow, 'dragstart');
    expect(dt.effectAllowed).toBe('copyMove');
    await drag(row('b'), 'dragover');
    expect(row('b').classList.contains('bg-accent')).toBe(true);
    expect(indicator()).toBeNull();
    await drag(row('b'), 'drop');
    expect(moveDocToSection).toHaveBeenCalledExactlyOnceWith(`${ws}/issue/a/doc.md`, 'b');
    expect(row('b').classList.contains('bg-accent')).toBe(false);
    expect(reorderSections).not.toHaveBeenCalled();

    await drag(documentRow, 'dragstart');
    const typeHeader = element('[data-collection-entry-type="issue"]').parentElement!;
    await drag(typeHeader, 'dragover');
    expect(typeHeader.classList.contains('bg-accent')).toBe(true);
    await drag(typeHeader, 'drop');
    expect(moveDocToSection).toHaveBeenLastCalledWith(`${ws}/issue/a/doc.md`, '');
  });
});
