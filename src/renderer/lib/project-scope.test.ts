import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DocContent,
  IrisDoc,
  IrisScanResult,
  ProjectScope,
  TerminalSessionInfo,
} from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { appISA } from '@renderer/cpu/isa/app-isa';
import { docISA } from '@renderer/cpu/isa/doc-isa';
import { PROJECT_SCOPE_RESOURCE } from '@renderer/cpu/isa/project-resources';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import {
  sessionStore,
  workspaceAnchorKey,
} from '@renderer/stores/session-store';
import { sessionViewStore } from '@renderer/stores/session-view-store';
import { terminalSessionKey } from '@renderer/lib/session-projection';

let projectISA: typeof import('@renderer/cpu/isa/project-isa').projectISA;
let editorStore: typeof import('@renderer/stores/editor-store').editorStore;
let projectStore: typeof import('@renderer/stores/project-store').projectStore;
let documentNavigationStore: typeof import('@renderer/stores/document-navigation-store').documentNavigationStore;
const invoke = vi.fn();
let generation = 10;

beforeAll(async () => {
  vi.stubGlobal('window', {
    setInterval,
    clearInterval,
    api: { invoke, on: vi.fn() },
  });
  ({ editorStore } = await import('@renderer/stores/editor-store'));
  ({ projectStore } = await import('@renderer/stores/project-store'));
  ({ documentNavigationStore } = await import('@renderer/stores/document-navigation-store'));
  ({ projectISA } = await import('@renderer/cpu/isa/project-isa'));
});

function session(
  scope: ProjectScope,
  id: string,
  overrides: Partial<TerminalSessionInfo> = {},
): TerminalSessionInfo {
  return {
    id,
    docPath: null,
    workspacePath: '.iris/default',
    agentId: 'shell',
    displayName: 'Shell',
    terminalTitle: null,
    projectRoot: scope.root,
    projectGeneration: scope.generation,
    cols: 80,
    rows: 24,
    pid: 1,
    state: 'idle',
    createdAt: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  invoke.mockReset();
  invoke.mockImplementation((_channel: string, payload: { path?: string }) =>
    Promise.resolve(docContent(payload.path ?? '.iris/default/issue/default.md')),
  );
  editorStore.closeSession();
  projectScopeState.set(null);
  projectScopeState.setSwitching(false);
  sessionStore.reset([], null);
  sessionViewStore.clear();
  documentNavigationStore.clear();
});

function docContent(path: string): DocContent {
  return {
    path,
    raw: '# test\n',
    body: '# test\n',
    frontmatter: null,
    frontmatterBroken: false,
  };
}

function scanDoc(path: string, type: IrisDoc['type'], workspacePath = '.iris/default'): IrisDoc {
  return {
    path,
    name: path.split('/').pop()!,
    type,
    workspacePath,
    sectionPath: '',
    title: null,
    status: null,
    frontmatter: null,
    frontmatterBroken: false,
    todos: [],
    mtimeMs: 1,
  };
}

function openProjectState(docs: IrisDoc[] = []): ProjectScope {
  const scope = { root: 'E:\\project-a', generation: generation++ };
  const scan: IrisScanResult = {
    projectRoot: scope.root,
    projectName: 'project-a',
    hasIris: true,
    layoutError: null,
    workspaces: [
      {
        path: '.iris/default',
        name: 'project-a',
        isDefault: true, sections: [],
        docs: docs.filter((doc) => doc.workspacePath === '.iris/default'),
        quickAccess: { workspacePath: '.iris/default', manifestPath: '.iris/default/quick-access.txt', exists: false, entries: [], diagnostics: [] },
      },
      {
        path: '.iris/spike',
        name: 'spike',
        isDefault: false, sections: [],
        docs: docs.filter((doc) => doc.workspacePath === '.iris/spike'),
        quickAccess: { workspacePath: '.iris/spike', manifestPath: '.iris/spike/quick-access.txt', exists: false, entries: [], diagnostics: [] },
      },
    ],
    scannedAt: 1,
  };
  projectStore.handleOpened({ scope, scan, sessions: [] });
  return scope;
}

function deferredBoolean(): {
  promise: Promise<boolean>;
  resolve: (value: boolean) => void;
} {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('project scope boundary', () => {
  it('gives project.open a write lock and project mutations a read lock', () => {
    const switchResources = projectISA['project.open']!.meta.resourceIdentifier({ root: 'B' });
    const saveResources = docISA['doc.save']!.meta.resourceIdentifier({ path: '.iris/default/issue/a.md' });

    expect(switchResources).toContainEqual({ id: PROJECT_SCOPE_RESOURCE, mode: 'write' });
    expect(saveResources).toContainEqual({ id: PROJECT_SCOPE_RESOURCE, mode: 'read' });
    expect(
      appISA['shell.reveal-project-item']!.meta.resourceIdentifier({
        path: '.iris/default/issue/a.md',
      }),
    ).toContainEqual({ id: PROJECT_SCOPE_RESOURCE, mode: 'read' });
    expect(
      appISA['shell.open-project-item']!.meta.resourceIdentifier({
        path: '.iris/default/issue/a.md',
      }),
    ).toContainEqual({ id: PROJECT_SCOPE_RESOURCE, mode: 'read' });
    expect(projectISA['window.open-project']).toBeDefined();
  });

  it('filters a session snapshot by both root and generation', () => {
    const current = { root: 'E:\\project-a', generation: 2 };
    const stale = { root: current.root, generation: 1 };
    projectScopeState.set(current);

    sessionStore.reset(
      [session(stale, 'stale'), session(current, 'current')],
      current,
    );

    expect(sessionStore.get().sessions.map((item) => item.id)).toEqual(['current']);
  });

  it('rejects a created session from an old generation', () => {
    const current = { root: 'E:\\project-a', generation: 2 };
    projectScopeState.set(current);
    sessionStore.reset([], current);

    sessionStore.handleCreated(session({ ...current, generation: 1 }, 'stale'));

    expect(sessionStore.get().sessions).toEqual([]);
  });
});

describe('session selection by anchor', () => {
  it('restores the selected terminal when returning to a document', () => {
    const scope = { root: 'E:\\project-a', generation: 2 };
    const docA = '.iris/default/issue/a.md';
    const docB = '.iris/default/issue/b.md';
    projectScopeState.set(scope);
    sessionStore.reset(
      [
        session(scope, 'a-1', { docPath: docA }),
        session(scope, 'a-2', { docPath: docA }),
        session(scope, 'b-1', { docPath: docB }),
        session(scope, 'b-2', { docPath: docB }),
      ],
      scope,
    );

    sessionViewStore.select(scope, docA, terminalSessionKey('a-1'));
    sessionViewStore.select(scope, docB, terminalSessionKey('b-1'));

    expect(sessionViewStore.selected(scope, docA)).toBe('terminal:a-1');
    expect(sessionViewStore.selected(scope, docB)).toBe('terminal:b-1');
  });

  it('forgets a remembered terminal after it is closed', () => {
    const scope = { root: 'E:\\project-a', generation: 2 };
    const docPath = '.iris/default/issue/a.md';
    projectScopeState.set(scope);
    sessionStore.reset(
      [
        session(scope, 'a-1', { docPath }),
        session(scope, 'a-2', { docPath }),
      ],
      scope,
    );

    sessionViewStore.select(scope, docPath, terminalSessionKey('a-1'));
    sessionStore.handleDestroyed('a-1');

    expect(sessionViewStore.selected(scope, docPath)).toBe('terminal:a-1');
  });

  it('does not let lifecycle state changes steal an explicit selection', () => {
    const scope = { root: 'E:\\project-a', generation: 2 };
    const docPath = '.iris/default/issue/a.md';
    projectScopeState.set(scope);
    sessionStore.reset(
      [
        session(scope, 'a-1', { docPath }),
        session(scope, 'a-2', { docPath }),
      ],
      scope,
    );

    sessionViewStore.select(scope, docPath, terminalSessionKey('a-1'));
    sessionStore.handlePatch('a-2', { state: 'active' });

    expect(sessionViewStore.selected(scope, docPath)).toBe('terminal:a-1');
  });

  it('does not let a newly created sibling steal an explicit selection', () => {
    const scope = { root: 'E:\\project-a', generation: 2 };
    const docPath = '.iris/default/issue/a.md';
    projectScopeState.set(scope);
    sessionStore.reset([session(scope, 'a-1', { docPath })], scope);
    sessionViewStore.select(scope, docPath, terminalSessionKey('a-1'));

    sessionStore.handleCreated(session(scope, 'a-2', { docPath }));

    expect(sessionViewStore.selected(scope, docPath)).toBe('terminal:a-1');
  });

  it('moves an explicit selection with a re-anchored session', () => {
    const scope = { root: 'E:\\project-a', generation: 2 };
    const docPath = '.iris/default/issue/a.md';
    const workspacePath = '.iris/spike';
    projectScopeState.set(scope);
    sessionStore.reset([session(scope, 'a-1', { docPath })], scope);
    sessionViewStore.select(scope, docPath, terminalSessionKey('a-1'));

    sessionStore.handlePatch('a-1', { docPath: null, workspacePath });

    expect(sessionViewStore.selected(scope, docPath)).toBe('terminal:a-1');
    expect(sessionViewStore.selected(scope, workspaceAnchorKey(workspacePath))).toBeNull();
  });

  it('clears anchor selections across project generations', () => {
    const first = { root: 'E:\\project-a', generation: 2 };
    const second = { root: 'E:\\project-b', generation: 3 };
    projectScopeState.set(first);
    sessionStore.reset([session(first, 'a-1')], first);
    sessionViewStore.select(first, workspaceAnchorKey('.iris/default'), terminalSessionKey('a-1'));

    projectScopeState.set(second);
    sessionStore.reset([session(second, 'b-1')], second);

    expect(sessionViewStore.selected(second, workspaceAnchorKey('.iris/default'))).toBeNull();
  });
});

describe('session activation transaction', () => {
  it('switches root sessions without a competing root synchronization', async () => {
    const scope = openProjectState();
    sessionStore.reset([session(scope, 'root-1'), session(scope, 'root-2')], scope);
    await projectStore.selectRoot();

    await expect(projectStore.activateSession('root-1')).resolves.toBe(true);

    expect(projectStore.get().view).toEqual({ kind: 'root' });
    expect(sessionViewStore.selected(scope, workspaceAnchorKey('.iris/default'))).toBe('terminal:root-1');
  });

  it('uses the same activation transaction for a sub-workspace', async () => {
    const scope = openProjectState();
    const workspacePath = '.iris/spike';
    sessionStore.reset(
      [session(scope, 'workspace-1', { workspacePath })],
      scope,
    );

    await expect(projectStore.activateSession('workspace-1')).resolves.toBe(true);

    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: workspacePath });
    expect(sessionViewStore.selected(scope, workspaceAnchorKey(workspacePath))).toBe('terminal:workspace-1');
  });

  it('changes neither view nor selection when leaving the editor is rejected', async () => {
    const scope = openProjectState();
    const docPath = '.iris/default/issue/a.md';
    sessionStore.reset(
      [session(scope, 'doc-1', { docPath }), session(scope, 'root-1')],
      scope,
    );
    await projectStore.selectDoc(docPath);
    sessionViewStore.select(scope, docPath, terminalSessionKey('doc-1'));
    const rootSelectionBefore = sessionViewStore.selected(scope, workspaceAnchorKey('.iris/default'));
    vi.spyOn(editorStore, 'flushBeforeSwitch').mockResolvedValue(false);

    await expect(projectStore.activateSession('root-1')).resolves.toBe(false);

    expect(projectStore.get().view).toEqual({ kind: 'doc', path: docPath });
    expect(sessionViewStore.selected(scope, docPath)).toBe('terminal:doc-1');
    expect(sessionViewStore.selected(scope, workspaceAnchorKey('.iris/default'))).toBe(rootSelectionBefore);
  });

  it('keeps the latest intent when an older navigation gate resolves later', async () => {
    const scope = openProjectState();
    const docPath = '.iris/default/issue/a.md';
    sessionStore.reset(
      [
        session(scope, 'doc-1', { docPath }),
        session(scope, 'doc-2', { docPath }),
        session(scope, 'root-1'),
      ],
      scope,
    );
    await projectStore.selectDoc(docPath);
    sessionViewStore.select(scope, docPath, terminalSessionKey('doc-1'));
    const gate = deferredBoolean();
    vi.spyOn(editorStore, 'flushBeforeSwitch').mockReturnValue(gate.promise);

    const staleActivation = projectStore.activateSession('root-1');
    await projectStore.activateSession('doc-2');
    gate.resolve(true);

    await expect(staleActivation).resolves.toBe(false);
    expect(projectStore.get().view).toEqual({ kind: 'doc', path: docPath });
    expect(sessionViewStore.selected(scope, docPath)).toBe('terminal:doc-2');
  });
});

describe('external document deletion recovery', () => {
  it('moves the selected document view to the surviving workspace hub', async () => {
    const docPath = '.iris/default/issue/a.md';
    const scope = openProjectState([scanDoc(docPath, 'issue')]);
    sessionStore.reset(
      [session(scope, 'doc-1', { docPath, workspacePath: '.iris/default' })],
      scope,
    );
    await projectStore.selectDoc(docPath);
    sessionViewStore.select(scope, docPath, terminalSessionKey('doc-1'));
    sessionStore.handlePatch('doc-1', {
      docPath: null,
      workspacePath: '.iris/default',
      orphanedDocPath: docPath,
    });

    const scan = projectStore.get().scan!;
    invoke.mockImplementation((channel: string) =>
      channel === CHANNELS.PROJECT_SCAN
        ? Promise.resolve({
            ...scan,
            workspaces: scan.workspaces.map((ws) => ({ ...ws, docs: [] })),
          })
        : Promise.resolve(docContent(docPath)),
    );

    await projectStore.refreshFromFs({
      projectRoot: scope.root,
      projectGeneration: scope.generation,
      changes: [{ kind: 'unlink', path: docPath }],
    });

    expect(projectStore.get().view).toEqual({ kind: 'root' });
    expect(sessionViewStore.selected(scope, workspaceAnchorKey('.iris/default'))).toBe(
      terminalSessionKey('doc-1'),
    );
  });

  it('returns to the workspace hub when a deleted document has no linked session (D1)', async () => {
    const docPath = '.iris/spike/issue/a.md';
    const scope = openProjectState([scanDoc(docPath, 'issue', '.iris/spike')]);
    await projectStore.selectDoc(docPath);
    const scan = projectStore.get().scan!;
    invoke.mockImplementation((channel: string) =>
      channel === CHANNELS.PROJECT_SCAN
        ? Promise.resolve({
            ...scan,
            workspaces: scan.workspaces.map((ws) => ({ ...ws, docs: [] })),
          })
        : Promise.resolve(docContent(docPath)),
    );

    await projectStore.refreshFromFs({
      projectRoot: scope.root,
      projectGeneration: scope.generation,
      changes: [{ kind: 'unlink', path: docPath }],
    });

    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: '.iris/spike' });
  });

  async function rescanWith(scope: ProjectScope, patch: Partial<IrisScanResult>): Promise<void> {
    const scan = projectStore.get().scan!;
    invoke.mockImplementation((channel: string) =>
      channel === CHANNELS.PROJECT_SCAN
        ? Promise.resolve({ ...scan, ...patch })
        : Promise.resolve(null),
    );
    await projectStore.refreshFromFs({
      projectRoot: scope.root,
      projectGeneration: scope.generation,
      changes: [{ kind: 'unlinkDir', path: '.iris/spike' }],
    });
  }

  it('leaves a hub, collection or todo view whose workspace was deleted (D4)', async () => {
    for (const open of [
      () => projectStore.selectWorkspace('.iris/spike'),
      () => projectStore.openCollection('issue', '.iris/spike'),
      () => projectStore.openTodos('.iris/spike'),
    ]) {
      const scope = openProjectState();
      await open();
      expect(projectStore.get().view.kind).not.toBe('root');
      const scan = projectStore.get().scan!;
      await rescanWith(scope, { workspaces: scan.workspaces.filter((ws) => ws.isDefault) });
      expect(projectStore.get().view).toEqual({ kind: 'root' });
    }
  });

  it('leaves collection and todo views when .iris disappears (D5)', async () => {
    for (const open of [
      () => projectStore.openCollection('issue', '.iris/default'),
      () => projectStore.openTodos('.iris/default'),
    ]) {
      const scope = openProjectState();
      await open();
      await rescanWith(scope, { hasIris: false, workspaces: [] });
      expect(projectStore.get().view).toEqual({ kind: 'root' });
    }
  });

  it('reports raw-tree loading and failure instead of an empty pane (D6)', async () => {
    openProjectState();
    expect(projectStore.get().rawTreeStatus).toBe('idle');
    let reject!: (err: Error) => void;
    invoke.mockImplementation((channel: string) =>
      channel === CHANNELS.PROJECT_RAW_TREE
        ? new Promise((_resolve, rej) => { reject = rej; })
        : Promise.resolve(null),
    );
    const pending = projectStore.refreshRawTree();
    expect(projectStore.get().rawTreeStatus).toBe('loading');
    reject(new Error('boom'));
    await pending;
    expect(projectStore.get()).toMatchObject({ rawTree: null, rawTreeStatus: 'failed' });
  });
});

describe('Markdown document navigation', () => {
  it('publishes a fragment only after the matching editor session is ready', async () => {
    const docPath = '.iris/default/issue/a.md';
    openProjectState([scanDoc(docPath, 'issue')]);

    await expect(projectStore.navigateDoc({ path: docPath, fragment: 'details' })).resolves.toBe(true);

    expect(documentNavigationStore.get()).toMatchObject({
      path: docPath,
      generation: editorStore.get()?.generation,
      fragment: 'details',
    });
  });

  it('clears a fragment target when a newer ordinary navigation begins', async () => {
    const first = '.iris/default/issue/a.md';
    const second = '.iris/default/issue/b.md';
    openProjectState([scanDoc(first, 'issue'), scanDoc(second, 'issue')]);
    await projectStore.navigateDoc({ path: first, fragment: 'details' });

    await projectStore.selectDoc(second);

    expect(documentNavigationStore.get()).toBeNull();
    expect(editorStore.get()?.path).toBe(second);
  });
});

describe('todo view memory', () => {
  it('restores the source document with fresh content and its selected terminal', async () => {
    const doc = scanDoc('.iris/default/issue/a.md', 'issue');
    const scope = openProjectState([doc]);
    await projectStore.selectDoc(doc.path);
    sessionViewStore.select(scope, doc.path, terminalSessionKey('doc-terminal'));

    await expect(projectStore.toggleTodos()).resolves.toBe(true);
    expect(projectStore.get().view).toEqual({ kind: 'todos', workspacePath: '.iris/default' });
    expect(editorStore.get()).toBeNull();
    invoke.mockResolvedValue({ ...docContent(doc.path), raw: '# updated\n', body: '# updated\n' });

    await expect(projectStore.toggleTodos()).resolves.toBe(true);
    expect(projectStore.get().view).toEqual({ kind: 'doc', path: doc.path });
    expect(editorStore.get()?.path).toBe(doc.path);
    expect(editorStore.get()?.originalBody).toBe('# updated\n');
    expect(sessionViewStore.selected(scope, doc.path)).toBe(terminalSessionKey('doc-terminal'));
  });

  it('restores the initial hub, root and workspace views and replaces the previous memory', async () => {
    openProjectState();
    await projectStore.toggleTodos();
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'root' });

    await projectStore.selectRoot();
    await projectStore.toggleTodos();
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'root' });

    await projectStore.selectWorkspace('.iris/spike');
    await projectStore.toggleTodos();
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: '.iris/spike' });
  });

  it('restores a collection selection and preserves its original return destination', async () => {
    const doc = scanDoc('.iris/default/issue/a.md', 'issue');
    openProjectState([doc]);
    await projectStore.selectWorkspace('.iris/spike');
    await projectStore.openCollection('issue', '.iris/default');
    await projectStore.selectCollectionDoc(doc.path);
    const source = projectStore.get().view;

    await projectStore.toggleTodos();
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual(source);
    expect(editorStore.get()?.path).toBe(doc.path);
    await projectStore.leaveCollection();
    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: '.iris/spike' });
  });

  it('keeps the source while changing todo scope or visiting and leaving a collection', async () => {
    openProjectState();
    await projectStore.selectRoot();
    await projectStore.openTodos('.iris/spike');
    await projectStore.openTodos('.iris/default');
    await projectStore.openCollection('issue', '.iris/default');
    await projectStore.leaveCollection();
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'root' });
  });

  it('remembers the new document after navigating out of todos', async () => {
    const doc = scanDoc('.iris/default/issue/a.md', 'issue');
    openProjectState([doc]);
    await projectStore.selectRoot();
    await projectStore.toggleTodos();
    await projectStore.selectDoc(doc.path);
    await projectStore.toggleTodos();
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'doc', path: doc.path });
  });

  it('keeps the view and memory intact when saving refuses navigation', async () => {
    openProjectState();
    await projectStore.selectWorkspace('.iris/spike');
    const flush = vi.spyOn(editorStore, 'flushBeforeSwitch').mockResolvedValue(false);
    await expect(projectStore.toggleTodos()).resolves.toBe(false);
    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: '.iris/spike' });
    flush.mockResolvedValue(true);
    await projectStore.toggleTodos();
    flush.mockResolvedValue(false);
    await expect(projectStore.toggleTodos()).resolves.toBe(false);
    expect(projectStore.get().view.kind).toBe('todos');
    flush.mockResolvedValue(true);
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: '.iris/spike' });
  });

  it('does not restore a stale target after a newer navigation intent', async () => {
    openProjectState();
    await projectStore.selectWorkspace('.iris/spike');
    await projectStore.toggleTodos();
    const pending = deferredBoolean();
    vi.spyOn(editorStore, 'flushBeforeSwitch').mockReturnValueOnce(pending.promise);
    const returning = projectStore.toggleTodos();
    await projectStore.selectRoot();
    pending.resolve(true);
    await expect(returning).resolves.toBe(false);
    expect(projectStore.get().view).toEqual({ kind: 'root' });
  });

  it('does not carry a previous project destination into the next project', async () => {
    openProjectState();
    await projectStore.selectWorkspace('.iris/spike');
    await projectStore.toggleTodos();
    openProjectState();
    await projectStore.toggleTodos();
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'root' });
  });

  it('falls back when the source document and then its workspace disappear', async () => {
    const doc = scanDoc('.iris/spike/issue/a.md', 'issue', '.iris/spike');
    openProjectState([doc]);
    await projectStore.selectDoc(doc.path);
    await projectStore.toggleTodos();
    projectStore.get().scan!.workspaces[1]!.docs = [];
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: '.iris/spike' });
    await projectStore.toggleTodos();
    projectStore.get().scan!.workspaces.splice(1);
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'root' });
  });

  it('clears a deleted collection selection and falls back for a deleted collection workspace', async () => {
    const doc = scanDoc('.iris/spike/issue/a.md', 'issue', '.iris/spike');
    openProjectState([doc]);
    await projectStore.openCollection('issue', '.iris/spike');
    await projectStore.selectCollectionDoc(doc.path);
    await projectStore.toggleTodos();
    projectStore.get().scan!.workspaces[1]!.docs = [];
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toMatchObject({ kind: 'collection', selectedPath: null });
    expect(editorStore.get()).toBeNull();
    await projectStore.toggleTodos();
    projectStore.get().scan!.workspaces.splice(1);
    await projectStore.toggleTodos();
    expect(projectStore.get().view).toEqual({ kind: 'root' });
  });
});

describe('document collection navigation', () => {
  it('restores the Todo main page after leaving a collection', async () => {
    openProjectState([scanDoc('.iris/default/issue/a.md', 'issue')]);
    await projectStore.openTodos('.iris/spike');

    await expect(projectStore.openCollection('issue', '.iris/default')).resolves.toBe(true);
    expect(projectStore.get().view).toMatchObject({
      kind: 'collection',
      type: 'issue',
      returnTo: { kind: 'todos', workspacePath: '.iris/spike' },
    });

    await expect(projectStore.leaveCollection()).resolves.toBe(true);
    expect(projectStore.get().view).toEqual({ kind: 'todos', workspacePath: '.iris/spike' });
  });

  it('restores the source document and workspace hub exactly', async () => {
    const source = scanDoc('.iris/spike/issue/source.md', 'issue', '.iris/spike');
    openProjectState([source]);
    await projectStore.selectDoc(source.path);
    await projectStore.openCollection('report', '.iris/default');
    await projectStore.leaveCollection();
    expect(projectStore.get().view).toEqual({ kind: 'doc', path: source.path });
    expect(editorStore.get()?.path).toBe(source.path);

    await projectStore.selectWorkspace('.iris/spike');
    await projectStore.openCollection('status', '.iris/spike');
    await projectStore.leaveCollection();
    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: '.iris/spike' });
  });

  it('does not enter or leave a collection when the editor refuses the switch', async () => {
    const issue = scanDoc('.iris/default/issue/a.md', 'issue');
    openProjectState([issue]);
    await projectStore.selectRoot();
    vi.spyOn(editorStore, 'flushBeforeSwitch').mockResolvedValue(false);

    await expect(projectStore.openCollection('issue', '.iris/default')).resolves.toBe(false);
    expect(projectStore.get().view).toEqual({ kind: 'root' });

    vi.mocked(editorStore.flushBeforeSwitch).mockResolvedValue(true);
    await projectStore.openCollection('issue', '.iris/default');
    vi.mocked(editorStore.flushBeforeSwitch).mockResolvedValue(false);
    await expect(projectStore.leaveCollection()).resolves.toBe(false);
    expect(projectStore.get().view).toMatchObject({ kind: 'collection', type: 'issue' });
  });

  it('keeps the original main-page target when changing collection type', async () => {
    openProjectState([
      scanDoc('.iris/default/issue/a.md', 'issue'),
      scanDoc('.iris/default/report/a.md', 'report'),
    ]);
    await projectStore.selectRoot();
    await projectStore.openCollection('issue', '.iris/default');

    await expect(projectStore.openCollection('report', '.iris/default')).resolves.toBe(true);
    expect(projectStore.get().view).toMatchObject({
      kind: 'collection',
      type: 'report',
      returnTo: { kind: 'root' },
      returnEntry: { type: 'issue', workspacePath: '.iris/default' },
    });

    await projectStore.leaveCollection();
    expect(projectStore.get().view).toEqual({ kind: 'root' });
  });

  it('selects only documents matching the collection type and workspace scope', async () => {
    const rootIssue = scanDoc('.iris/default/issue/a.md', 'issue');
    const rootReport = scanDoc('.iris/default/report/a.md', 'report');
    const nestedIssue = scanDoc('.iris/spike/issue/a.md', 'issue', '.iris/spike');
    openProjectState([rootIssue, rootReport, nestedIssue]);
    await projectStore.openCollection('issue', '.iris/default');

    await expect(projectStore.selectCollectionDoc(rootReport.path)).resolves.toBe(false);
    await expect(projectStore.selectCollectionDoc(nestedIssue.path)).resolves.toBe(false);
    await expect(projectStore.selectCollectionDoc(rootIssue.path)).resolves.toBe(true);
    expect(projectStore.get().view).toMatchObject({
      kind: 'collection',
      type: 'issue',
      workspacePath: '.iris/default',
      selectedPath: rootIssue.path,
    });
  });

  it('remembers selection per type and opens the selected document in the main shell', async () => {
    const issue = scanDoc('.iris/default/issue/a.md', 'issue');
    const report = scanDoc('.iris/default/report/a.md', 'report');
    openProjectState([issue, report]);
    await projectStore.openCollection('issue', '.iris/default');
    await projectStore.selectCollectionDoc(issue.path);
    await projectStore.openCollection('report', '.iris/default');
    await projectStore.selectCollectionDoc(report.path);

    await projectStore.openCollection('issue', '.iris/default');
    expect(projectStore.get().view).toMatchObject({ selectedPath: issue.path });
    await expect(projectStore.openCollectionDocInDefaultView()).resolves.toBe(true);
    expect(projectStore.get().view).toEqual({ kind: 'doc', path: issue.path });
    expect(editorStore.get()?.path).toBe(issue.path);
  });

  it('falls back to the source workspace when the return document disappears', async () => {
    const source = scanDoc('.iris/spike/issue/source.md', 'issue', '.iris/spike');
    const report = scanDoc('.iris/default/report/a.md', 'report');
    openProjectState([source, report]);
    await projectStore.selectDoc(source.path);
    await projectStore.openCollection('report', '.iris/default');

    const scan = projectStore.get().scan!;
    const spike = scan.workspaces[1]!;
    spike.docs = [];
    await expect(projectStore.leaveCollection()).resolves.toBe(true);
    expect(projectStore.get().view).toEqual({ kind: 'workspace', path: '.iris/spike' });
  });

  it('falls back to the root hub when the return workspace disappears', async () => {
    openProjectState([]);
    await projectStore.selectWorkspace('.iris/spike');
    await projectStore.openCollection('issue', '.iris/spike');

    projectStore.get().scan!.workspaces.splice(1);
    await expect(projectStore.leaveCollection()).resolves.toBe(true);
    expect(projectStore.get().view).toEqual({ kind: 'root' });
  });
});
