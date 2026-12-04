/** @vitest-environment jsdom */
/**
 * Issue 2026-12-02 新建文档扫描不到的潜在问题 — follow-up finding 9: a correct
 * snapshot can still show no row for a document. Searching must reach into
 * folded peer workspaces (types and sections already opened while
 * filtering), the selected document must say why it has no row when a rule
 * hides it, and the filter must not follow the user into another project.
 */
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IrisDoc, IrisWorkspace } from '@shared/types';
import { LensTree } from '@renderer/components/lens/LensTree';
import { TooltipProvider } from '@renderer/components/ui/tooltip';
import { lensPrefs } from '@renderer/stores/lens-prefs';
import { leftPanePrefs } from './left-pane-prefs';

const project = vi.hoisted(() => ({
  scope: { root: 'C:/lens-visibility', generation: 1 },
  view: { kind: 'root' } as { kind: 'root' } | { kind: 'doc'; path: string | null },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en-US' } }),
}));
vi.mock('@renderer/stores/project-store', () => ({
  useProject: () => ({ view: project.view, scope: { ...project.scope } }),
  projectStore: {},
}));
vi.mock('./section-actions', () => ({
  createSection: vi.fn(), renameSection: vi.fn(), deleteSection: vi.fn(),
  reorderSections: vi.fn(), moveDocToSection: vi.fn(),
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
  aggregateProjectionState: () => null,
  sessionProjectionAnchorKey: () => null,
}));
vi.mock('./session-actions', () => ({ openWorkspaceSession: vi.fn() }));
vi.mock('./iris-agent-actions', () => ({ openIrisAgent: vi.fn() }));
vi.mock('./session-projection-actions', () => ({ closeProjectedSession: vi.fn() }));
vi.mock('./shell-actions', () => ({ openProjectItem: vi.fn(), revealProjectItem: vi.fn() }));
vi.mock('./clipboard', () => ({ writeClipboardText: vi.fn() }));
vi.mock('@renderer/components/layout/RightPane', () => ({ LauncherMenuItems: () => null }));
vi.mock('@renderer/components/lens/ExternalSection', () => ({ ExternalSection: () => null }));
vi.mock('@renderer/components/doc/CreateDocDialog', () => ({ openCreateDialog: vi.fn() }));
vi.mock('@renderer/components/doc/DocContextMenu', () => ({
  DocContextMenu: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@renderer/components/project/CreateWorkspaceDialog', () => ({ CreateWorkspaceDialog: () => null }));

function doc(workspacePath: string, name: string, status = 'Todo'): IrisDoc {
  return {
    path: `${workspacePath}/issue/${name}.md`, name: `${name}.md`, type: 'issue', workspacePath,
    sectionPath: '', title: null, status, frontmatter: null, frontmatterBroken: false, todos: [], mtimeMs: 0,
  };
}
function workspace(path: string, docs: IrisDoc[]): IrisWorkspace {
  return {
    path, name: path.split('/').at(-1)!, isDefault: path === '.iris/default', sections: [], docs,
    external: { workspacePath: path, manifestPath: `${path}/external.txt`, exists: false, entries: [], diagnostics: [] },
  };
}

const defaultWs = workspace('.iris/default', [doc('.iris/default', 'alpha'), doc('.iris/default', 'closed', 'Done')]);
const peer = workspace('.iris/spike', [doc('.iris/spike', 'needle')]);

let host: HTMLDivElement;
let root: Root;

const rowFor = (path: string): Element | null => host.querySelector(`button[aria-label="${path}"]`);
const notice = (): Element | null => host.querySelector('[role="status"]');

async function render(): Promise<void> {
  await act(async () =>
    root.render(createElement(TooltipProvider, null, createElement(LensTree, { workspaces: [defaultWs, peer] }))),
  );
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  project.scope = { root: 'C:/lens-visibility', generation: project.scope.generation + 1 };
  project.view = { kind: 'root' };
  lensPrefs.switchProject(project.scope.root);
  lensPrefs.setFilter('');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await render();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('search reaches folded workspaces', () => {
  it('a folded peer workspace with a hit opens while filtering and folds back afterwards', async () => {
    expect(leftPanePrefs.workspaceOpen(project.scope.root, '.iris/spike', false)).toBe(false);
    expect(rowFor('.iris/spike/issue/needle.md')).toBeNull();
    await act(async () => lensPrefs.setFilter('needle'));
    expect(rowFor('.iris/spike/issue/needle.md')).not.toBeNull();
    await act(async () => lensPrefs.setFilter(''));
    expect(rowFor('.iris/spike/issue/needle.md')).toBeNull();
  });
});

describe('a selected document hidden by a rule says so', () => {
  it('explains a filter-hidden selection and clears the filter on request', async () => {
    project.view = { kind: 'doc', path: '.iris/default/issue/alpha.md' };
    await act(async () => lensPrefs.setFilter('needle'));
    expect(notice()?.textContent).toContain('layout.selectedHiddenByFilter');
    const clear = [...host.querySelectorAll('button')].find((button) => button.textContent === 'layout.clearFilter')!;
    await act(async () => clear.click());
    expect(lensPrefs.get().filter).toBe('');
    expect(notice()).toBeNull();
    expect(rowFor('.iris/default/issue/alpha.md')).not.toBeNull();
  });

  it('explains a status-hidden selection (no clear button: the filter is not the cause)', async () => {
    project.view = { kind: 'doc', path: '.iris/default/issue/closed.md' };
    await render();
    expect(rowFor('.iris/default/issue/closed.md')).toBeNull();
    expect(notice()?.textContent).toContain('layout.selectedHiddenByStatus');
    expect(notice()?.textContent).not.toContain('layout.clearFilter');
  });

  it('shows nothing for a visible selection', async () => {
    project.view = { kind: 'doc', path: '.iris/default/issue/alpha.md' };
    await render();
    expect(notice()).toBeNull();
  });
});

describe('the filter belongs to a project', () => {
  it('switching projects clears the query and switching back restores it', () => {
    lensPrefs.switchProject('C:/project-a');
    lensPrefs.setFilter('needle');
    lensPrefs.switchProject('C:/project-b');
    expect(lensPrefs.get().filter).toBe('');
    lensPrefs.switchProject('C:/project-a');
    expect(lensPrefs.get().filter).toBe('needle');
  });
});
