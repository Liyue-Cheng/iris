/**
 * Issue 2026-12-02 新建文档扫描不到的潜在问题, follow-up finding 5: clicking a
 * document again while its first read was still in flight left the view in
 * `docLoading` forever. The second click superseded the only read (new
 * navigation intent) but, seeing the target already selected, started none.
 * A repeated navigation to a loading target now adopts the read in flight.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocContent, IrisScanResult, ProjectScope } from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { healthStore } from '@renderer/stores/health-store';
import { documentNavigationStore } from '@renderer/stores/document-navigation-store';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), dispatch: vi.fn() }));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: mocks.dispatch } }));
vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));

let store: typeof import('@renderer/stores/project-store').projectStore;
let editor: typeof import('@renderer/stores/editor-store').editorStore;

let generation = 0;
let scope: ProjectScope = { root: 'E:/probe/nav', generation };
const A = '.iris/default/issue/a.md';
const B = '.iris/default/issue/b.md';

function scan(paths: string[]): IrisScanResult {
  return {
    projectRoot: scope.root,
    projectName: 'probe',
    hasIris: true,
    layoutError: null,
    scannedAt: 1,
    completeness: { complete: true, issues: [] },
    workspaces: [
      {
        path: '.iris/default',
        name: 'probe',
        isDefault: true,
        sections: [],
        docs: paths.map((path) => ({
          path,
          name: path.split('/').at(-1)!,
          type: 'issue' as const,
          workspacePath: '.iris/default',
          sectionPath: '',
          title: null,
          status: 'Todo',
          frontmatter: null,
          frontmatterBroken: false,
          todos: [],
          mtimeMs: 1,
        })),
        quickAccess: { workspacePath: '.iris/default', manifestPath: '.iris/default/quick-access.txt', exists: false, entries: [], diagnostics: [] },
      },
    ],
  };
}

const content = (path: string): DocContent => ({
  path,
  raw: `# ${path}\n`,
  body: `# ${path}\n`,
  frontmatter: null,
  frontmatterBroken: false,
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const reads = (): unknown[][] => mocks.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.DOC_READ);

/** Answer DOC_READ from per-path deferreds; anything else resolves empty. */
function routeReads(pending: Map<string, ReturnType<typeof deferred<DocContent>>>): void {
  mocks.invoke.mockImplementation((channel: string, payload: { path?: string }) => {
    if (channel === CHANNELS.DOC_READ && payload.path) {
      let entry = pending.get(payload.path);
      if (!entry) {
        entry = deferred<DocContent>();
        pending.set(payload.path, entry);
      }
      return entry.promise;
    }
    return Promise.resolve(null);
  });
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 0));
  expect(check()).toBe(true);
}

beforeAll(async () => {
  vi.stubGlobal('window', {
    api: { invoke: mocks.invoke, on: vi.fn(() => () => {}) },
    setInterval,
    clearInterval,
    addEventListener: vi.fn(),
  });
  store = (await import('@renderer/stores/project-store')).projectStore;
  editor = (await import('@renderer/stores/editor-store')).editorStore;
});

beforeEach(async () => {
  mocks.invoke.mockReset();
  mocks.dispatch.mockReset();
  healthStore.clear();
  // A new generation per test: reopening the same scope would keep the
  // previous test's view.
  generation += 1;
  scope = { root: 'E:/probe/nav', generation };
  store.handleOpened({ scope, scan: scan([A, B]), sessions: [] });
});

afterEach(() => {
  editor.closeSession();
  vi.restoreAllMocks();
  healthStore.clear();
});

describe('repeated navigation to a document that is still loading', () => {
  it.each(['doc', 'collection'] as const)('re-reads a %s changed during its initial load', async (kind) => {
    const firstRead = deferred<DocContent>();
    const latest = { ...content(A), raw: 'newest bytes', body: 'newest bytes' };
    mocks.invoke.mockImplementation((channel: string) => channel === CHANNELS.PROJECT_SCAN
      ? Promise.resolve(scan([A, B])) : Promise.resolve(latest));
    if (kind === 'collection') await store.openCollection('issue', '.iris/default');
    mocks.invoke.mockReturnValueOnce(firstRead.promise);
    const opening = kind === 'doc' ? store.selectDoc(A) : store.selectCollectionDoc(A);
    await until(() => reads().length === 1);
    await store.refreshFromFs({
      projectRoot: scope.root, projectGeneration: scope.generation,
      changes: [{ kind: 'change', path: A }],
    });
    firstRead.resolve(content(A));
    await expect(opening).resolves.toBe(true);
    expect(reads()).toHaveLength(2);
    expect(editor.get()?.baselineRaw).toBe('newest bytes');
  });

  it('reconciles current document bytes even without a file event', async () => {
    mocks.invoke.mockResolvedValueOnce(content(A));
    await store.selectDoc(A);
    mocks.invoke.mockResolvedValueOnce({ ...content(A), raw: 'missed change', body: 'missed change' });
    await store.refreshCurrentDocument();
    expect(editor.get()?.baselineRaw).toBe('missed change');
  });

  it('does not invalidate a slow initial load for periodic reconciliation alone', async () => {
    const firstRead = deferred<DocContent>();
    mocks.invoke.mockReturnValueOnce(firstRead.promise);
    const opening = store.selectDoc(A);
    await until(() => reads().length === 1);
    await store.refreshCurrentDocument();
    await store.refreshCurrentDocument();
    firstRead.resolve(content(A));
    await expect(opening).resolves.toBe(true);
    expect(reads()).toHaveLength(1);
    expect(editor.get()?.baselineRaw).toBe(content(A).raw);
  });

  it('refreshes the open document after an ancestor directory replacement', async () => {
    mocks.invoke.mockResolvedValueOnce(content(A));
    await store.selectDoc(A);
    mocks.invoke.mockResolvedValueOnce({ ...content(A), raw: 'directory replacement', body: 'directory replacement' });
    await store.refreshCurrentDocument({
      projectRoot: scope.root, projectGeneration: scope.generation,
      changes: [{ kind: 'addDir', path: '.iris/default/issue' }],
    });
    expect(editor.get()?.baselineRaw).toBe('directory replacement');
  });

  it('recovers a failed initial read on reconciliation without reopening the document', async () => {
    mocks.invoke.mockRejectedValueOnce(new Error('temporary sharing violation'));
    await expect(store.selectDoc(A)).resolves.toBe(false);
    expect(store.get().docError).toBe('temporary sharing violation');
    mocks.invoke.mockResolvedValueOnce(content(A));
    await store.refreshCurrentDocument();
    expect(editor.get()?.path).toBe(A);
    expect(store.get()).toMatchObject({ docLoading: false, docError: null });
  });

  it('ignores document refresh events belonging to a previous project generation', async () => {
    mocks.invoke.mockResolvedValueOnce(content(A));
    await store.selectDoc(A);
    await store.refreshCurrentDocument({
      projectRoot: scope.root, projectGeneration: scope.generation - 1,
      changes: [], resync: 'watcher-ready',
    });
    expect(reads()).toHaveLength(1);
  });

  it.each(['doc', 'collection'] as const)('carries edits typed during a %s move to the new path only', async kind => {
    const target = '.iris/default/issue/review/a.md';
    mocks.invoke.mockResolvedValue(content(A));
    if (kind === 'collection') await store.openCollection('issue', '.iris/default');
    await (kind === 'doc' ? store.selectDoc(A) : store.selectCollectionDoc(A));
    const current = editor.get()!;
    editor.finishBodyHydration(A, current.generation, current.originalBody);
    const op = store.beginMoveTransaction(scope, path => path === A);
    editor.registerBodyFlush(A, current.generation, () => 'late keystrokes');
    mocks.invoke.mockImplementation((channel: string) => Promise.resolve(
      channel === CHANNELS.PROJECT_SCAN ? scan([target, B]) : { ...content(A), path: target },
    ));
    await store.followMovedDocs(scope, [{ from: A, to: target }]);
    store.settleOp(op, 'success');
    expect(store.get().view).toMatchObject(kind === 'doc' ? { kind, path: target } : { kind, selectedPath: target });
    expect(editor.get()).toMatchObject({ path: target, originalBody: 'late keystrokes', dirty: true, conflict: null });
    editor.setBodyFromEditor(A, current.generation, 'stale');
    await expect(editor.save()).resolves.toEqual({ status: 'saved' });
    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith('doc.save', {
      path: target, content: 'late keystrokes', expectedContent: current.baselineRaw,
    });
  });

  it.each(['doc', 'collection'] as const)('preserves an unreported %s draft through deletion and recreation', async (kind) => {
    mocks.invoke.mockResolvedValue(content(A));
    if (kind === 'collection') await store.openCollection('issue', '.iris/default');
    await (kind === 'doc' ? store.selectDoc(A) : store.selectCollectionDoc(A));
    const current = editor.get()!;
    editor.finishBodyHydration(A, current.generation, current.originalBody);
    editor.registerBodyFlush(A, current.generation, () => 'typing not yet reported');
    mocks.invoke.mockImplementation((channel: string) => Promise.resolve(
      channel === CHANNELS.PROJECT_SCAN ? scan([B]) : content(A),
    ));
    await store.refreshFromFs({
      projectRoot: scope.root, projectGeneration: scope.generation,
      changes: [{ kind: 'unlink', path: A }],
    });
    expect(editor.get()).toMatchObject({ path: A, bodyCurrent: 'typing not yet reported', dirty: true });
    expect(store.get().view).toMatchObject(kind === 'doc' ? { kind, path: A } : { kind, selectedPath: A });

    const replacement = { ...content(A), raw: 'replacement bytes', body: 'replacement bytes' };
    mocks.invoke.mockImplementation((channel: string) => Promise.resolve(
      channel === CHANNELS.PROJECT_SCAN ? scan([A, B]) : replacement,
    ));
    await store.refreshFromFs({
      projectRoot: scope.root, projectGeneration: scope.generation,
      changes: [{ kind: 'add', path: A }],
    });
    await vi.waitFor(() => expect(editor.get()?.conflict?.raw).toBe('replacement bytes'));
    expect(editor.get()).toMatchObject({ bodyCurrent: 'typing not yet reported', dirty: true });
  });

  it('preserves a collection draft when its whole workspace disappears', async () => {
    mocks.invoke.mockResolvedValue(content(A));
    await store.openCollection('issue', '.iris/default');
    await store.selectCollectionDoc(A);
    const current = editor.get()!;
    editor.finishBodyHydration(A, current.generation, current.originalBody);
    editor.setBodyFromEditor(A, current.generation, 'local draft');
    mocks.invoke.mockImplementation((channel: string) => Promise.resolve(
      channel === CHANNELS.PROJECT_SCAN ? { ...scan([]), workspaces: [] } : content(A),
    ));
    await store.refreshFromFs({
      projectRoot: scope.root, projectGeneration: scope.generation,
      changes: [{ kind: 'unlinkDir', path: '.iris/default' }],
    });
    expect(editor.get()).toMatchObject({ path: A, bodyCurrent: 'local draft', dirty: true });
    expect(store.get().view).toMatchObject({ kind: 'collection', selectedPath: A });
  });

  it('recovers a loading selection retired by a scan during a replacement gap', async () => {
    const firstRead = deferred<DocContent>();
    mocks.invoke.mockReturnValueOnce(firstRead.promise);
    const opening = store.selectDoc(A);
    await until(() => reads().length === 1);
    mocks.invoke.mockResolvedValueOnce(scan([B]));
    await store.rescan();
    firstRead.resolve(content(A));
    await expect(opening).resolves.toBe(false);
    expect(editor.get()).toBeNull();
    mocks.invoke.mockResolvedValueOnce({ ...content(A), raw: 'restored', body: 'restored' });
    await store.refreshCurrentDocument();
    expect(store.get()).toMatchObject({ docLoading: false, docError: null });
    expect(editor.get()?.baselineRaw).toBe('restored');
  });

  it('a second click on the loading document reuses the read and ends ready', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<DocContent>>>();
    routeReads(pending);

    const first = store.selectDoc(A);
    await until(() => reads().length === 1);
    const second = store.selectDoc(A);
    pending.get(A)!.resolve(content(A));

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(reads()).toHaveLength(1);
    expect(store.get().docLoading).toBe(false);
    expect(editor.get()?.path).toBe(A);
  });

  it('a fragment navigation to the loading document lands once the read returns', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<DocContent>>>();
    routeReads(pending);

    const first = store.selectDoc(A);
    await until(() => reads().length === 1);
    const jump = store.navigateDoc({ path: A, fragment: 'heading' });
    expect(documentNavigationStore.getPending(A)).toBe(true);
    pending.get(A)!.resolve(content(A));

    await expect(jump).resolves.toBe(true);
    await first;
    expect(store.get().docLoading).toBe(false);
    expect(editor.get()?.path).toBe(A);
    expect(documentNavigationStore.getPending(A)).toBe(false);
    expect(documentNavigationStore.get()).toMatchObject({ path: A, fragment: 'heading', generation: editor.get()!.generation });
  });

  it('cancels a pending fragment when another navigation supersedes it', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<DocContent>>>();
    routeReads(pending);
    const jump = store.navigateDoc({ path: A, fragment: 'heading' });
    await until(() => reads().length === 1);
    const select = store.selectDoc(B);
    expect(documentNavigationStore.getPending(A)).toBe(false);
    await until(() => reads().length === 2);
    pending.get(A)!.resolve(content(A));
    pending.get(B)!.resolve(content(B));
    await expect(jump).resolves.toBe(false);
    await expect(select).resolves.toBe(true);
    expect(documentNavigationStore.get()).toBeNull();
  });

  it('keeps the existing session when a save prevents fragment navigation', async () => {
    mocks.invoke.mockResolvedValue(content(A));
    await store.selectDoc(A);
    const current = editor.get();
    vi.spyOn(editor, 'flushBeforeSwitch').mockResolvedValue(false);
    await expect(store.navigateDoc({ path: B, fragment: 'heading' })).resolves.toBe(false);
    expect(documentNavigationStore.getPending(B)).toBe(false);
    expect(documentNavigationStore.get()).toBeNull();
    expect(editor.get()).toBe(current);
  });

  it('discards a pending read when a confirmed deletion retires its path', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<DocContent>>>();
    routeReads(pending);
    const opening = store.selectDoc(A);
    await until(() => reads().length === 1);
    store.forgetDeletedDocuments(scope, A);
    pending.get(A)!.resolve(content(A));
    await expect(opening).resolves.toBe(false);
    expect(editor.get()).toBeNull();
    // Recreating the path starts its own read.
    mocks.invoke.mockResolvedValue(content(A));
    await expect(store.selectDoc(A)).resolves.toBe(true);
    expect(editor.get()?.path).toBe(A);
  });

  it('control: switching to another document still supersedes the first read', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<DocContent>>>();
    routeReads(pending);

    const first = store.selectDoc(A);
    await until(() => reads().length === 1);
    const second = store.selectDoc(B);
    await until(() => reads().length === 2);
    pending.get(A)!.resolve(content(A));
    pending.get(B)!.resolve(content(B));

    await expect(Promise.all([first, second])).resolves.toEqual([false, true]);
    expect(store.get().view).toEqual({ kind: 'doc', path: B });
    expect(editor.get()?.path).toBe(B);
    expect(store.get().docLoading).toBe(false);
  });

  it('a second click on a loading collection document reuses the read and ends ready', async () => {
    const pending = new Map<string, ReturnType<typeof deferred<DocContent>>>();
    routeReads(pending);
    await store.openCollection('issue', '.iris/default');

    const first = store.selectCollectionDoc(A);
    await until(() => reads().length === 1);
    const second = store.selectCollectionDoc(A);
    pending.get(A)!.resolve(content(A));

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(reads()).toHaveLength(1);
    expect(store.get().docLoading).toBe(false);
    expect(editor.get()?.path).toBe(A);
  });
});
