/**
 * Renderer side of issue 2026-12-02 新建文档扫描不到的潜在问题: no file-system
 * event may be lost between the watcher and the projection, whatever the
 * order in which scans, project switches and restores complete.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FsIrisChangedEvent, IrisScanResult, ProjectScope } from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { healthStore } from '@renderer/stores/health-store';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), dispatch: vi.fn() }));
vi.mock('@renderer/cpu', () => ({ pipeline: { dispatch: mocks.dispatch } }));
vi.mock('@renderer/i18n', () => ({ translate: (key: string) => key }));

let store: typeof import('@renderer/stores/project-store').projectStore;

const scopeA: ProjectScope = { root: 'E:/probe/a', generation: 1 };
const scopeB: ProjectScope = { root: 'E:/probe/b', generation: 2 };
const NEW = '.iris/default/issue/new.md';
const OLD = '.iris/default/issue/old.md';

function scan(scope: ProjectScope, paths: string[], issues: { path: string; code: string }[] = []): IrisScanResult {
  return {
    projectRoot: scope.root,
    projectName: 'probe',
    hasIris: true,
    layoutError: null,
    scannedAt: 1,
    completeness: { complete: issues.length === 0, issues },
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

const event = (scope: ProjectScope, extra: Partial<FsIrisChangedEvent> = {}): FsIrisChangedEvent => ({
  projectRoot: scope.root,
  projectGeneration: scope.generation,
  changes: [{ kind: 'add', path: NEW }],
  ...extra,
});

const opened = (scope: ProjectScope, paths: string[] = []): void =>
  store.handleOpened({ scope, scan: scan(scope, paths), sessions: [] });

const paths = (): string[] => store.get().scan!.workspaces[0]!.docs.map((doc) => doc.path);

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const scanCalls = (scope?: ProjectScope) =>
  mocks.invoke.mock.calls.filter(
    ([channel, payload]) =>
      channel === CHANNELS.PROJECT_SCAN &&
      (!scope || (payload as { expectedScope: ProjectScope }).expectedScope.root === scope.root),
  );

beforeAll(async () => {
  vi.stubGlobal('window', {
    api: { invoke: mocks.invoke, on: vi.fn(() => () => {}) },
    setInterval,
    clearInterval,
    addEventListener: vi.fn(),
  });
  store = (await import('@renderer/stores/project-store')).projectStore;
});

beforeEach(() => {
  mocks.invoke.mockReset();
  healthStore.clear();
  opened(scopeA, [OLD]);
});

afterEach(() => {
  vi.restoreAllMocks();
  healthStore.clear();
});

describe('scan lane', () => {
  it('coalesces events of one scope into a follow-up scan', async () => {
    const first = deferred<IrisScanResult>();
    mocks.invoke.mockReturnValueOnce(first.promise).mockResolvedValueOnce(scan(scopeA, [OLD, NEW]));
    const one = store.refreshFromFs(event(scopeA));
    const two = store.refreshFromFs(event(scopeA));
    first.resolve(scan(scopeA, [OLD]));
    await Promise.all([one, two]);
    expect(scanCalls()).toHaveLength(2);
    expect(paths()).toEqual([OLD, NEW]);
  });

  it('does not let a slow scan of project A swallow an event of project B (gap 2)', async () => {
    const slowA = deferred<IrisScanResult>();
    mocks.invoke.mockReturnValueOnce(slowA.promise).mockResolvedValueOnce(scan(scopeB, [NEW]));
    const a = store.refreshFromFs(event(scopeA));
    opened(scopeB);
    await store.refreshFromFs(event(scopeB));
    slowA.resolve(scan(scopeA, [OLD]));
    await a;
    expect(scanCalls(scopeB)).toHaveLength(1);
    expect(store.get().scope).toEqual(scopeB);
    expect(paths()).toEqual([NEW]);
  });

  it('gives up on a scan that never answers instead of freezing the lane', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      mocks.invoke
        .mockReturnValueOnce(new Promise(() => {}))
        .mockResolvedValueOnce(scan(scopeA, [OLD, NEW]));
      const first = store.refreshFromFs(event(scopeA));
      const joined = store.refreshFromFs(event(scopeA));
      await vi.advanceTimersByTimeAsync(30_000);
      await Promise.all([first, joined]);
      expect(paths()).toEqual([OLD, NEW]);
      expect(healthStore.get().some((item) => item.domain === 'project-projection')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('scans on a watcher resync, which carries no paths', async () => {
    mocks.invoke.mockResolvedValueOnce(scan(scopeA, [OLD, NEW]));
    await store.refreshFromFs(event(scopeA, { changes: [], resync: 'watcher-ready' }));
    expect(scanCalls()[0]![1]).toMatchObject({ reason: 'resync' });
    expect(paths()).toEqual([OLD, NEW]);
  });
});

describe('events while opening (gap 3)', () => {
  it('replays an event received during a renderer restore', async () => {
    const restoreScan = deferred<IrisScanResult>();
    mocks.invoke.mockReturnValueOnce(restoreScan.promise).mockResolvedValueOnce(scan(scopeA, [OLD, NEW]));
    const restoring = store.restoreActive(scopeA);
    await store.refreshFromFs(event(scopeA));
    restoreScan.resolve(scan(scopeA, [OLD]));
    await restoring;
    await vi.waitFor(() => expect(paths()).toEqual([OLD, NEW]));
    expect(scanCalls()).toHaveLength(2);
  });

  it('replays an event that arrived before the switch committed', async () => {
    mocks.invoke.mockResolvedValueOnce(scan(scopeB, [NEW]));
    store.markOpening();
    store.noteUncommittedFsEvent(event(scopeB, { changes: [], resync: 'project-committed' }));
    opened(scopeB);
    await vi.waitFor(() => expect(paths()).toEqual([NEW]));
  });

  it('ignores a parked event of another generation', async () => {
    store.noteUncommittedFsEvent(event({ root: scopeB.root, generation: 99 }));
    opened(scopeB);
    await Promise.resolve();
    expect(scanCalls()).toHaveLength(0);
  });

  it('replays parked events of the current project when a switch rolls back', async () => {
    mocks.invoke.mockResolvedValueOnce(scan(scopeA, [OLD, NEW]));
    store.markOpening();
    await store.refreshFromFs(event(scopeA));
    store.handleOpenFailed('switch failed');
    await vi.waitFor(() => expect(paths()).toEqual([OLD, NEW]));
  });
});

describe('failed and incomplete scans (gap 4)', () => {
  it('retries automatically after a rejected scan', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.invoke.mockRejectedValueOnce(new Error('transient')).mockResolvedValueOnce(scan(scopeA, [OLD, NEW]));
    await store.refreshFromFs(event(scopeA));
    expect(healthStore.get().some((item) => item.domain === 'project-projection')).toBe(true);
    await vi.waitFor(() => expect(paths()).toEqual([OLD, NEW]), { timeout: 2000 });
    expect(scanCalls()[1]![1]).toMatchObject({ reason: 'retry' });
    expect(healthStore.get().some((item) => item.domain === 'project-projection')).toBe(false);
  });

  it('keeps documents of an unreadable folder and retries', async () => {
    mocks.invoke
      .mockResolvedValueOnce(scan(scopeA, [], [{ path: '.iris/default/issue', code: 'EACCES' }]))
      .mockResolvedValueOnce(scan(scopeA, [OLD, NEW]));
    await store.refreshFromFs(event(scopeA));
    expect(paths()).toEqual([OLD]);
    expect(healthStore.get().some((item) => item.domain === 'project-projection')).toBe(true);
    await vi.waitFor(() => expect(paths()).toEqual([OLD, NEW]), { timeout: 2000 });
  });
});
