/**
 * Issue 2026-12-02 新建文档扫描不到的潜在问题 — follow-up audit ("左栏状态与
 * 交互链路续查"), findings 2–8 at the store level. Each test pins the
 * corrected behavior of a sequence the audit reproduced as a defect:
 *
 *  2  a move bound to the project it started in, even across a switch
 *  3  a hung raw-tree listing no longer holds the document scan lane
 *  4  one ordered commit channel for open / restore / rescan snapshots, and
 *     per-scope parking of events that arrive while a project opens
 *  6  a move's unlink is not a deletion; a stale unlink tail re-verifies
 *  7  previews are overlays over the base snapshot (no jump back, no dupes)
 *  8  a document selected before it is projected is revealed once it is
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocContent, FsIrisChangedEvent, IrisScanResult, ProjectScope } from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { duplicateDocPaths } from '@shared/scan-overlay';
import { healthStore } from '@renderer/stores/health-store';
import { forgetReadingPositions, getSourcePreference, setSourcePreference } from './scroll-memory';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), dispatch: vi.fn() }));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: mocks.dispatch } }));
vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));

let store: typeof import('@renderer/stores/project-store').projectStore;
let editor: typeof import('@renderer/stores/editor-store').editorStore;
let prefs: typeof import('./left-pane-prefs').leftPanePrefs;
let actions: typeof import('./section-actions');

const ISSUE = '.iris/default/issue';
const A = `${ISSUE}/a.md`;
const B = `${ISSUE}/b.md`;
const NEW = `${ISSUE}/new.md`;
const MOVED_A = `${ISSUE}/dest/a.md`;

let generation = 100;
let scope: ProjectScope;
let other: ProjectScope;

function scan(
  forScope: ProjectScope,
  paths: string[],
  seq?: number,
  sections: Array<{ path: string; rank: number | null }> = [],
): IrisScanResult {
  return {
    projectRoot: forScope.root,
    projectName: 'probe',
    hasIris: true,
    layoutError: null,
    scannedAt: 1,
    ...(seq !== undefined ? { snapshotSeq: seq } : {}),
    completeness: { complete: true, issues: [] },
    workspaces: [
      {
        path: '.iris/default',
        name: 'probe',
        isDefault: true,
        sections: sections.map((section) => ({ type: 'issue' as const, path: section.path, rank: section.rank })),
        docs: paths.map((path) => {
          const rel = path.slice(`${ISSUE}/`.length);
          const slash = rel.lastIndexOf('/');
          return {
            path,
            name: rel.slice(slash + 1),
            type: 'issue' as const,
            workspacePath: '.iris/default',
            sectionPath: slash < 0 ? '' : rel.slice(0, slash),
            title: null,
            status: 'Todo',
            frontmatter: null,
            frontmatterBroken: false,
            todos: [],
            mtimeMs: 1,
          };
        }),
        quickAccess: { workspacePath: '.iris/default', manifestPath: '.iris/default/quick-access.txt', exists: false, entries: [], diagnostics: [] },
      },
    ],
  } as IrisScanResult;
}

const content = (path: string): DocContent => ({ path, raw: '', body: '', frontmatter: null, frontmatterBroken: false });

const event = (forScope: ProjectScope, changes: FsIrisChangedEvent['changes']): FsIrisChangedEvent => ({
  projectRoot: forScope.root,
  projectGeneration: forScope.generation,
  changes,
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const paths = (): string[] => store.get().scan!.workspaces[0]!.docs.map((doc) => doc.path);
const calls = (channel: string): unknown[][] => mocks.invoke.mock.calls.filter(([c]) => c === channel);

/** Route invoke by channel: queued answers per channel, else a default. */
function route(
  answers: Partial<Record<string, Array<unknown | Promise<unknown>>>>,
  fallback: (channel: string, payload: unknown) => unknown = (channel, payload) =>
    channel === CHANNELS.DOC_READ ? content((payload as { path: string }).path) : null,
): void {
  mocks.invoke.mockImplementation(async (channel: string, payload: unknown) => {
    const queue = answers[channel];
    if (queue && queue.length > 0) return queue.shift();
    return fallback(channel, payload);
  });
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
  prefs = (await import('./left-pane-prefs')).leftPanePrefs;
  actions = await import('./section-actions');
});

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.dispatch.mockReset();
  healthStore.clear();
  generation += 2;
  scope = { root: 'E:/probe/sidebar', generation };
  forgetReadingPositions(scope.root, ISSUE);
  other = { root: 'E:/probe/other', generation: generation + 1 };
  store.handleOpened({ scope, scan: scan(scope, [A, B], 10), sessions: [] });
});

afterEach(() => {
  vi.useRealTimers();
  editor.closeSession();
  vi.restoreAllMocks();
  healthStore.clear();
});

describe('finding 4: one ordered commit channel', () => {
  it('a rescan that started before a same-scope reopen cannot overwrite the reopen', async () => {
    const slow = deferred<IrisScanResult>();
    route({ [CHANNELS.PROJECT_SCAN]: [slow.promise] });
    const refreshing = store.refreshFromFs(event(scope, [{ kind: 'change', path: A }]));
    store.markOpening();
    store.handleOpened({ scope, scan: scan(scope, [A, B, NEW], 12), sessions: [] });
    slow.resolve(scan(scope, [A, B], 11));
    await refreshing;
    expect(paths()).toEqual([A, B, NEW]);
  });

  it('a late open result cannot overwrite a newer rescan', async () => {
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [A, B, NEW], 20)] });
    await store.refreshFromFs(event(scope, [{ kind: 'add', path: NEW }]));
    store.handleOpened({ scope, scan: scan(scope, [A, B], 19), sessions: [] });
    expect(paths()).toEqual([A, B, NEW]);
    expect(store.get().phase).toBe('ready');
  });

  it('parks events per scope while opening: a later event of the old project cannot evict the new one', async () => {
    route({ [CHANNELS.PROJECT_SCAN]: [scan(other, [NEW], 30)] });
    store.markOpening();
    store.noteUncommittedFsEvent(event(other, [{ kind: 'add', path: NEW }]));
    await store.refreshFromFs(event(scope, [{ kind: 'add', path: B }]));
    store.handleOpened({ scope: other, scan: scan(other, [], 29), sessions: [] });
    await vi.waitFor(() => expect(paths()).toEqual([NEW]));
    expect(calls(CHANNELS.PROJECT_SCAN)).toHaveLength(1);
  });
});

describe('finding 3: the raw tree has its own lane', () => {
  it('a raw-tree listing that never answers does not block a forced document scan', async () => {
    prefs.setMode(scope.root, 'files');
    route(
      { [CHANNELS.PROJECT_SCAN]: [scan(scope, [A, B], 40), scan(scope, [A, B, NEW], 41)] },
      (channel) => (channel === CHANNELS.PROJECT_RAW_TREE ? new Promise(() => {}) : null),
    );
    await store.refreshFromFs(event(scope, [{ kind: 'change', path: A }]));
    expect(calls(CHANNELS.PROJECT_RAW_TREE).length).toBeGreaterThanOrEqual(1);
    await store.rescan({ force: true, reason: 'manual' });
    expect(calls(CHANNELS.PROJECT_SCAN)).toHaveLength(2);
    expect(paths()).toEqual([A, B, NEW]);
    prefs.setMode(scope.root, 'documents');
  });
});

describe('restore is bounded and retried', () => {
  it('a restore scan that never answers times out, then a retry restores the project', async () => {
    vi.useFakeTimers();
    const fresh: ProjectScope = { root: 'E:/probe/restore', generation: generation + 50 };
    let attempt = 0;
    mocks.invoke.mockImplementation((channel: string) => {
      if (channel !== CHANNELS.PROJECT_SCAN) return Promise.resolve(null);
      attempt += 1;
      return attempt === 1 ? new Promise(() => {}) : Promise.resolve(scan(fresh, [NEW], 50));
    });
    const restoring = store.restoreActive(fresh);
    expect(store.get().phase).toBe('opening');
    await vi.advanceTimersByTimeAsync(30_000);
    await restoring;
    expect(store.get().error).toMatch(/did not answer/);
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(store.get().phase).toBe('ready'));
    expect(paths()).toEqual([NEW]);
    expect(calls(CHANNELS.PROJECT_SCAN).every(([, payload]) => (payload as { reason: string }).reason === 'restore')).toBe(true);
  });
});

describe('finding 7: previews are overlays over the trusted snapshot', () => {
  it('a scan started after the preview does not paint the old position back', async () => {
    const preview = store.previewDocMove(scope, A, 'dest');
    expect(preview).toMatchObject({ ok: true, to: MOVED_A });
    expect(paths()).toEqual([B, MOVED_A]);
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [A, B], 11)] });
    await store.rescan();
    expect(paths()).toEqual([B, MOVED_A]);
    // The move lands; once a snapshot shows it the overlay is no longer needed.
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [B, MOVED_A], 12)] });
    await store.rescan();
    if (preview.ok) store.settleOp(preview.opId, 'success');
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [A, B], 13)] });
    await store.rescan();
    // An external tool moved it back later: the projection follows the disk.
    expect(paths()).toEqual([A, B]);
  });

  it('refuses a preview onto an existing name instead of duplicating the path', () => {
    store.handleOpened({ scope, scan: scan(scope, [A, MOVED_A], 11), sessions: [] });
    expect(store.previewDocMove(scope, A, 'dest')).toEqual({ ok: false, reason: 'conflict' });
    expect(duplicateDocPaths(store.get().scan!)).toEqual([]);
    expect(paths()).toEqual([A, MOVED_A]);
  });

  it('refuses a second move of a document still being moved', () => {
    const first = store.previewDocMove(scope, A, 'dest');
    expect(first.ok).toBe(true);
    expect(store.previewDocMove(scope, A, 'other')).toEqual({ ok: false, reason: 'busy' });
  });

  it('a failed move drops the overlay and rescans to the disk state', async () => {
    const preview = store.previewDocMove(scope, A, 'dest');
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [A, B], 11)] });
    if (preview.ok) store.settleOp(preview.opId, 'failure');
    expect(paths()).toEqual([A, B]);
    await vi.waitFor(() => expect(calls(CHANNELS.PROJECT_SCAN)).toHaveLength(1));
  });

  it('a section reorder preview survives an older snapshot', async () => {
    const sections = [{ path: 'x', rank: null }, { path: 'y', rank: null }];
    store.handleOpened({ scope, scan: scan(scope, [A], 11, sections), sessions: [] });
    const opId = store.previewSectionOrder(scope, { workspacePath: '.iris/default', type: 'issue', parentPath: '', names: ['y', 'x'] });
    expect(opId).not.toBeNull();
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [A], 12, sections)] });
    await store.rescan();
    const ranks = store.get().scan!.workspaces[0]!.sections.map((section) => [section.path, section.rank]);
    expect(ranks).toEqual([['x', 1], ['y', 0]]);
  });
});

describe('finding 6: moves versus watcher unlinks', () => {
  async function openDoc(path: string): Promise<void> {
    route({ [CHANNELS.DOC_READ]: [content(path)] });
    await expect(store.selectDoc(path)).resolves.toBe(true);
  }

  it("the source's unlink during a move keeps the selection; the move then follows it", async () => {
    await openDoc(A);
    editor.toggleMode();
    const preview = store.previewDocMove(scope, A, 'dest');
    expect(preview.ok).toBe(true);
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [B, MOVED_A], 11)] });
    const reads = calls(CHANNELS.DOC_READ).length;
    await store.refreshFromFs(event(scope, [{ kind: 'unlink', path: A }, { kind: 'add', path: MOVED_A }]));
    await store.refreshCurrentDocument();
    expect(calls(CHANNELS.DOC_READ)).toHaveLength(reads);
    expect(store.get().view).toEqual({ kind: 'doc', path: A });
    expect(getSourcePreference(scope.root, A)).toBe(true);

    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [B, MOVED_A], 12)], [CHANNELS.DOC_READ]: [content(MOVED_A)] });
    await store.followMovedDocs(scope, [{ from: A, to: MOVED_A }]);
    if (preview.ok) store.settleOp(preview.opId, 'success');
    expect(store.get().view).toEqual({ kind: 'doc', path: MOVED_A });
    expect(editor.get()).toMatchObject({ path: MOVED_A, mode: 'source' });
    expect(getSourcePreference(scope.root, A)).toBe(false);
  });

  it('an unlink whose path is back in the latest snapshot does not clear the selection', async () => {
    await openDoc(A);
    editor.toggleMode();
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [A, B], 11)] });
    await store.refreshFromFs(event(scope, [{ kind: 'unlink', path: A }]));
    expect(store.get().view).toEqual({ kind: 'doc', path: A });
    expect(getSourcePreference(scope.root, A)).toBe(true);
  });

  it('invalidates closed documents under a confirmed folder deletion', async () => {
    store.handleOpened({ scope, scan: scan(scope, [A, MOVED_A], 11), sessions: [] });
    setSourcePreference(scope.root, A, true);
    setSourcePreference(scope.root, MOVED_A, true);
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [A], 12)] });
    await store.refreshFromFs(event(scope, [{ kind: 'unlinkDir', path: `${ISSUE}/dest` }]));
    expect(getSourcePreference(scope.root, A)).toBe(true);
    expect(getSourcePreference(scope.root, MOVED_A)).toBe(false);
  });

  it('control: a real deletion still clears the selection', async () => {
    await openDoc(A);
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [B], 11)] });
    await store.refreshFromFs(event(scope, [{ kind: 'unlink', path: A }]));
    // D1: back to the (default) workspace hub, not an empty editor pane.
    expect(store.get().view).toEqual({ kind: 'root' });
  });
});

describe('finding 2: actions stay in the project they started in', () => {
  it('followMovedDocs after a project switch navigates nothing', async () => {
    route({ [CHANNELS.DOC_READ]: [content(A)] });
    await store.selectDoc(A);
    const slow = deferred<IrisScanResult>();
    route({ [CHANNELS.PROJECT_SCAN]: [slow.promise] });
    const following = store.followMovedDocs(scope, [{ from: A, to: MOVED_A }]);
    store.markOpening();
    store.handleOpened({ scope: other, scan: scan(other, [A], 60), sessions: [] });
    route({ [CHANNELS.DOC_READ]: [content(A)] });
    await store.selectDoc(A);
    slow.resolve(scan(scope, [B, MOVED_A], 11));
    await following;
    expect(store.get().scope).toEqual(other);
    expect(store.get().view).toEqual({ kind: 'doc', path: A });
    expect(calls(CHANNELS.DOC_READ).some(([, payload]) => (payload as { path: string }).path === MOVED_A)).toBe(false);
  });

  it('a move whose save prompt outlives a project switch is neither previewed nor dispatched', async () => {
    route({ [CHANNELS.DOC_READ]: [content(A)] });
    await store.selectDoc(A);
    const flush = deferred<boolean>();
    vi.spyOn(editor, 'flushBeforeSwitch').mockReturnValue(flush.promise);
    const moving = actions.moveDocToSection(A, 'dest');
    store.markOpening();
    store.handleOpened({ scope: other, scan: scan(other, [A], 61), sessions: [] });
    flush.resolve(true);
    await expect(moving).resolves.toBe(false);
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(paths()).toEqual([A]);
  });

  it('a move dispatches with the scope it started in', async () => {
    mocks.dispatch.mockResolvedValueOnce({ id: 'plan', files: [], moves: [{ from: A, to: MOVED_A }] })
      .mockResolvedValue({ moves: [{ from: A, to: MOVED_A }] });
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [B, MOVED_A], 11)] });
    await expect(actions.moveDocToSection(A, 'dest')).resolves.toBe(true);
    expect(mocks.dispatch).toHaveBeenCalledWith('doc.move', { path: A, sectionPath: 'dest', previewId: 'plan', expectedScope: scope });
    expect(paths()).toEqual([B, MOVED_A]);
  });
});

describe('finding 8: reveal once projected', () => {
  it('selecting a document before its snapshot expands its section when the snapshot lands', async () => {
    const reveal = vi.spyOn(prefs, 'revealDocument');
    const created = `${ISSUE}/deep/c.md`;
    route({ [CHANNELS.DOC_READ]: [content(created)] });
    await store.selectDoc(created);
    expect(reveal).not.toHaveBeenCalled();
    route({ [CHANNELS.PROJECT_SCAN]: [scan(scope, [A, B, created], 11)] });
    await store.refreshFromFs(event(scope, [{ kind: 'add', path: created }]));
    expect(reveal).toHaveBeenCalledWith(scope.root, '.iris/default', 'issue', 'deep');
  });
});
