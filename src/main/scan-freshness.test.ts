/**
 * Regression tests for issue 2026-12-02 新建文档扫描不到的潜在问题: every path
 * by which a document on disk could stay missing (or stale) in the projection.
 * Each test reproduces one gap the audit demonstrated on the pre-fix code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FsIrisChangedEvent, IrisScanResult } from '@shared/types';
import { clearScanCache, invalidateScanCache, scanCacheSize, scanProject } from './iris-scanner';
import { ProjectManager } from './project-manager';

vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const docs = (scan: IrisScanResult) => scan.workspaces.flatMap((ws) => ws.docs);
const body = (status = 'Todo'): string => `---\ntitle: probe\nstatus: ${status}\n---\n- [ ] probe\n`;
const OLD = new Date('2026-01-01T00:00:00Z');

let root: string;
let manager: ProjectManager | null = null;

async function write(rel: string, text = body()): Promise<string> {
  const abs = join(root, rel);
  await fs.mkdir(join(abs, '..'), { recursive: true });
  await fs.writeFile(abs, text);
  return abs;
}

function watcherReady(pm: ProjectManager): Promise<void> {
  return new Promise((resolve) => {
    const onHealth = (event: { domain: string; state: string }): void => {
      if (event.domain === 'project-watcher' && event.state === 'healthy') {
        pm.off('healthChanged', onHealth);
        resolve();
      }
    };
    pm.on('healthChanged', onHealth);
  });
}

function collect(pm: ProjectManager): FsIrisChangedEvent[] {
  const events: FsIrisChangedEvent[] = [];
  pm.on('irisChanged', (event: FsIrisChangedEvent) => events.push(event));
  return events;
}

beforeEach(async () => {
  clearScanCache();
  root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'iris-scan-fresh-')));
  await fs.mkdir(join(root, '.iris/default/issue'), { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await manager?.close();
  manager = null;
  clearScanCache();
  await fs.rm(root, { recursive: true, force: true });
});

describe('watcher gaps (gap 1)', () => {
  it('resyncs after ready when a file landed between the open scan and the watcher', async () => {
    manager = new ProjectManager();
    const prepared = await manager.prepareOpen(root);
    await write('.iris/default/issue/gap.md');
    const events = collect(manager);
    const ready = watcherReady(manager);
    const initial = await manager.activatePrepared(prepared);
    expect(docs(initial)).toHaveLength(0);
    await ready;
    expect(events.some((event) => event.resync === 'watcher-ready')).toBe(true);
    expect(docs(await manager.scan({ reason: 'resync' })).map((doc) => doc.path)).toEqual([
      '.iris/default/issue/gap.md',
    ]);
  });

  it('re-issues the resync on commit once the watcher is ready', async () => {
    manager = new ProjectManager();
    const ready = watcherReady(manager);
    await manager.open(root);
    await ready;
    const events = collect(manager);
    manager.requestResync('project-committed');
    expect(events).toEqual([{ projectRoot: root, changes: [], resync: 'project-committed' }]);
  });

  it('does not claim a resync before the watcher is ready', async () => {
    manager = new ProjectManager();
    const prepared = await manager.prepareOpen(root);
    const events = collect(manager);
    await manager.activatePrepared(prepared);
    manager.requestResync('project-committed');
    expect(events.filter((event) => event.resync === 'project-committed')).toHaveLength(0);
  });

  it('resyncs after a watcher rebuild covering files written during the outage', async () => {
    manager = new ProjectManager();
    const ready = watcherReady(manager);
    await manager.open(root);
    await ready;
    const internals = manager as unknown as {
      watcher: { close(): Promise<void> };
      watcherGeneration: number;
      rebuildWatcher(root: string, generation: number): Promise<void>;
    };
    await internals.watcher.close();
    await write('.iris/default/issue/during-outage.md');
    const events = collect(manager);
    const rebuilt = watcherReady(manager);
    await internals.rebuildWatcher(root, internals.watcherGeneration);
    await rebuilt;
    expect(events.some((event) => event.resync === 'watcher-ready')).toBe(true);
    expect(docs(await manager.scan())).toHaveLength(1);
  });
});

describe('batch starvation (gap 6)', () => {
  it('delivers batches while a writer never pauses for the quiet period', async () => {
    manager = new ProjectManager();
    const ready = watcherReady(manager);
    await manager.open(root);
    await ready;
    const events = collect(manager);
    const batchesDuringWrites: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      await write(`.iris/default/issue/burst-${i}.md`);
      await pause(60);
      batchesDuringWrites.push(events.filter((event) => event.changes.length > 0).length);
    }
    // ~2.4 s of uninterrupted writes: the 1 s cap must have fired at least once.
    expect(batchesDuringWrites.at(-1)).toBeGreaterThanOrEqual(1);
    await vi.waitFor(async () => expect(docs(await manager!.scan())).toHaveLength(40), { timeout: 5000 });
  });
});

describe('external document and companion changes', () => {
  it('watches a later-created .iris and prompt entry but excludes unrelated project trees', async () => {
    await fs.rm(join(root, '.iris'), { recursive: true, force: true });
    await write('node_modules/package/index.js', 'module');
    await write('.git/objects/object', 'git object');
    await write('src/file.ts', 'source');
    await write('.github/workflows/ci.yml', 'workflow');
    manager = new ProjectManager();
    const ready = watcherReady(manager);
    await manager.open(root);
    await ready;
    const events = collect(manager);
    const promptChanged = vi.fn();
    manager.on('promptChanged', promptChanged);
    await write('.github/copilot-instructions.md', 'project instructions');
    await vi.waitFor(() => expect(promptChanged).toHaveBeenCalled());
    expect(events).toHaveLength(0);
    const path = '.iris/default/issue/created-later.md';
    await write(path);
    await vi.waitFor(() => expect(events.some((event) => event.changes.some((change) =>
      change.path === path && change.kind === 'add',
    ))).toBe(true));
    const internals = manager as unknown as { watcher: { getWatched(): Record<string, string[]> } };
    const watched = internals.watcher.getWatched();
    expect(watched[join(root, 'node_modules')]).toBeUndefined();
    expect(watched[join(root, '.git')]).toBeUndefined();
    expect(watched[join(root, 'src')]).toBeUndefined();
    expect(watched[join(root, '.github/workflows')]).toBeUndefined();
    expect(watched[join(root, '.github')]).toEqual(['copilot-instructions.md']);
  });

  it('reports equal-size atomic replacements and subsequent writes to the replaced file', async () => {
    const path = '.iris/default/issue/atomic.md';
    const abs = await write(path, body('Done'));
    manager = new ProjectManager();
    const ready = watcherReady(manager);
    await manager.open(root);
    await ready;
    const events = collect(manager);
    await fs.writeFile(`${abs}.tmp`, body('Todo'));
    await fs.rename(`${abs}.tmp`, abs);
    await vi.waitFor(() => expect(events.some((event) => event.changes.some((change) =>
      change.path === path && (change.kind === 'change' || change.kind === 'add'),
    ))).toBe(true));
    expect((await manager.readDoc(path)).frontmatter?.status).toBe('Todo');
    events.length = 0;
    await fs.writeFile(abs, body('Done'));
    await vi.waitFor(() => expect(events.some((event) => event.changes.some((change) =>
      change.path === path && change.kind === 'change',
    ))).toBe(true));
    expect((await manager.readDoc(path)).frontmatter?.status).toBe('Done');
  });

  it('reports a new companion directory and its files without reopening the project', async () => {
    const docPath = '.iris/default/issue/assets.md';
    const assetPath = '.iris/default/issue/assets.assets/new.txt';
    await write(docPath);
    manager = new ProjectManager();
    const ready = watcherReady(manager);
    await manager.open(root);
    await ready;
    const events = collect(manager);
    await write(assetPath, 'external asset');
    await vi.waitFor(() => expect(events.some((event) => event.changes.some((change) =>
      change.path === assetPath && change.kind === 'add',
    ))).toBe(true));
    expect((await manager.listAssets(docPath)).assets.map((asset) => asset.path)).toContain(assetPath);
    events.length = 0;
    await fs.unlink(join(root, assetPath));
    await vi.waitFor(() => expect(events.some((event) => event.changes.some((change) =>
      change.path === assetPath && change.kind === 'unlink',
    ))).toBe(true));
    expect((await manager.listAssets(docPath)).assets).toHaveLength(0);
  });

  it('continues watching when the .iris directory is deleted and recreated', async () => {
    await write('.iris/default/issue/before.md');
    manager = new ProjectManager();
    const ready = watcherReady(manager);
    await manager.open(root);
    await ready;
    const events = collect(manager);
    await fs.rm(join(root, '.iris'), { recursive: true, force: true });
    await vi.waitFor(() => expect(events.some((event) => event.changes.some((change) =>
      change.path === '.iris' && change.kind === 'unlinkDir',
    ))).toBe(true));
    events.length = 0;
    const path = '.iris/default/issue/after.md';
    await write(path);
    await vi.waitFor(() => expect(events.some((event) => event.changes.some((change) =>
      change.path === path && change.kind === 'add',
    ))).toBe(true), { timeout: 3_000 });
    events.length = 0;
    await write(path, body('Done'));
    await vi.waitFor(() => expect(events.some((event) => event.changes.some((change) =>
      change.path === path && change.kind === 'change',
    ))).toBe(true));
    expect(docs(await manager.scan()).map((doc) => doc.status)).toEqual(['Done']);
  });
});

describe('parse cache safety (gap 5)', () => {
  it('sees an equal-size rewrite whose mtime was restored', async () => {
    const file = await write('.iris/default/issue/cache.md', body('Done'));
    await fs.utimes(file, OLD, OLD);
    expect(docs(await scanProject(root, { trustCache: true }))[0]?.status).toBe('Done');
    await pause(20); // let ctime move on coarse clocks
    await fs.writeFile(file, body('Todo'));
    await fs.utimes(file, OLD, OLD);
    expect(docs(await scanProject(root, { trustCache: true }))[0]?.status).toBe('Todo');
  });

  it('sees a delete + recreate with equal size and mtime', async () => {
    const file = await write('.iris/default/issue/reused.md', body('Done'));
    await fs.utimes(file, OLD, OLD);
    await scanProject(root, { trustCache: true });
    await fs.unlink(file);
    await pause(20);
    await fs.writeFile(file, body('Todo'));
    await fs.utimes(file, OLD, OLD);
    expect(docs(await scanProject(root, { trustCache: true }))[0]?.status).toBe('Todo');
  });

  it('never reuses a parse when the caller does not trust the cache', async () => {
    const file = await write('.iris/default/issue/untrusted.md', body('Done'));
    await fs.utimes(file, OLD, OLD);
    await scanProject(root);
    const readFile = vi.spyOn(fs, 'open');
    await scanProject(root);
    expect(readFile.mock.calls.some(([path]) => String(path) === file)).toBe(true);
  });

  it('reuses a settled parse only when trusted', async () => {
    const file = await write('.iris/default/issue/settled.md', body('Done'));
    await fs.utimes(file, OLD, OLD);
    await scanProject(root);
    const readFile = vi.spyOn(fs, 'open');
    await scanProject(root, { trustCache: true });
    expect(readFile.mock.calls.some(([path]) => String(path) === file)).toBe(false);
  });

  it('does not cache a file modified within the racy window', async () => {
    await write('.iris/default/issue/fresh.md');
    await scanProject(root);
    expect(scanCacheSize(root)).toBe(0);
  });

  it('invalidates a path and everything below it', async () => {
    const file = await write('.iris/default/issue/sec/nested.md');
    await fs.utimes(file, OLD, OLD);
    await scanProject(root);
    expect(scanCacheSize(root)).toBe(1);
    invalidateScanCache(root, join(root, '.iris/default/issue/sec'));
    expect(scanCacheSize(root)).toBe(0);
  });

  it('drops a project partition when the project closes', async () => {
    const file = await write('.iris/default/issue/closed.md');
    await fs.utimes(file, OLD, OLD);
    manager = new ProjectManager();
    await manager.open(root);
    await manager.scan();
    expect(scanCacheSize(root)).toBe(1);
    await manager.close();
    expect(scanCacheSize(root)).toBe(0);
  });

  it('trusts the cache only while the watcher is ready', async () => {
    const file = await write('.iris/default/issue/watched.md', body('Done'));
    await fs.utimes(file, OLD, OLD);
    manager = new ProjectManager();
    const ready = watcherReady(manager);
    await manager.open(root);
    await ready;
    await manager.scan();
    const readFile = vi.spyOn(fs, 'open');
    await manager.scan();
    expect(readFile.mock.calls.some(([path]) => String(path) === file)).toBe(false);
    readFile.mockClear();
    await manager.scan({ force: true });
    expect(readFile.mock.calls.some(([path]) => String(path) === file)).toBe(true);
  });
});

describe('scan completeness (gap 4)', () => {
  function failOnce(method: 'readdir' | 'open', target: string, code: string): void {
    const original = fs[method].bind(fs) as (...args: unknown[]) => Promise<unknown>;
    let failed = false;
    vi.spyOn(fs, method).mockImplementation((async (path: unknown, ...rest: unknown[]) => {
      if (String(path) === target && !failed) {
        failed = true;
        throw Object.assign(new Error(`injected ${code}`), { code });
      }
      return original(path, ...rest);
    }) as never);
  }

  it('reports an unreadable typed folder instead of listing it as empty', async () => {
    await write('.iris/default/issue/exists.md');
    failOnce('readdir', join(root, '.iris/default/issue'), 'EACCES');
    const scan = await scanProject(root);
    expect(scan.completeness).toEqual({
      complete: false,
      issues: [{ path: '.iris/default/issue', code: 'EACCES' }],
    });
    expect((await scanProject(root)).completeness?.complete).toBe(true);
  });

  it('retries transient errors before reporting them', async () => {
    await write('.iris/default/issue/exists.md');
    failOnce('readdir', join(root, '.iris/default/issue'), 'EBUSY');
    const scan = await scanProject(root);
    expect(scan.completeness?.complete).toBe(true);
    expect(docs(scan)).toHaveLength(1);
  });

  it('treats a folder that vanished as absent, not as a failure', async () => {
    failOnce('readdir', join(root, '.iris/default/issue'), 'ENOENT');
    expect((await scanProject(root)).completeness?.complete).toBe(true);
  });

  it('reports an unreadable document', async () => {
    const file = await write('.iris/default/issue/locked.md');
    failOnce('open', file, 'EACCES');
    const scan = await scanProject(root);
    expect(scan.completeness?.issues).toEqual([{ path: '.iris/default/issue/locked.md', code: 'EACCES' }]);
  });

  it('reports an unreadable .iris root instead of projecting an uninitialized project', async () => {
    failOnce('readdir', join(root, '.iris'), 'EACCES');
    const scan = await scanProject(root);
    expect(scan.hasIris).toBe(true);
    expect(scan.completeness?.issues).toEqual([{ path: '.iris', code: 'EACCES' }]);
  });

  it('keeps healthy workspaces when one peer workspace fails', async () => {
    await write('.iris/default/issue/good.md');
    await write('.iris/peer/issue/good.md');
    const original = fs.lstat.bind(fs);
    vi.spyOn(fs, 'lstat').mockImplementation((async (path: unknown, ...rest: unknown[]) => {
      if (String(path) === join(root, '.iris/peer')) {
        throw Object.assign(new Error('injected'), { code: 'ENOENT' });
      }
      return (original as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
    }) as never);
    const scan = await scanProject(root);
    expect(scan.workspaces.map((ws) => ws.path)).toEqual(['.iris/default']);
    expect(docs(scan)).toHaveLength(1);
    expect(scan.completeness?.issues.map((issue) => issue.path)).toEqual(['.iris/peer']);
  });
});
