import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import chokidar from 'chokidar';
import { ProjectManager } from './project-manager';

vi.mock('chokidar', () => ({ default: { watch: vi.fn() } }));
vi.mock('./logger', () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

let root: string;
let manager: ProjectManager;
let watchers: (EventEmitter & { close: ReturnType<typeof vi.fn> })[];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'iris-project-watch-retry-')));
  watchers = [];
  vi.mocked(chokidar.watch).mockReset().mockImplementation(() => {
    const watcher = Object.assign(new EventEmitter(), { close: vi.fn(async () => {}) });
    watchers.push(watcher);
    return watcher as unknown as ReturnType<typeof chokidar.watch>;
  });
  manager = new ProjectManager();
});

afterEach(async () => {
  await manager.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

it('reconciles prompt state read-only after startup and watcher recovery gaps', async () => {
  await mkdir(join(root, '.iris/default/issue'), { recursive: true });
  const settingsPath = join(root, '.iris/settings.json');
  const entryPath = join(root, 'AGENTS.md');
  const entry = '<iris-software>\nkeep protected rules\n</iris-software>\n<iris-project>\nkeep project rules\n</iris-project>\n';
  await writeFile(settingsPath, '{invalid settings');
  await writeFile(entryPath, entry);
  await manager.open(root);
  expect((await manager.softwarePromptState()).project.state).toBe('invalid-settings');
  const valid = JSON.stringify({ version: 1, prompts: { project: 'keep project rules' }, agentContext: { entries: ['AGENTS.md'] } });
  await writeFile(settingsPath, valid);
  const changed = vi.fn();
  manager.on('promptChanged', changed);
  watchers[0]!.emit('ready');
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect((await manager.softwarePromptState()).project.error).toBeNull();

  // Replace a watcher without individual change notifications: recovery must
  // re-inspect the settings and notify prompt-only consumers as well.
  const internals = manager as unknown as {
    watcherGeneration: number;
    rebuildWatcher(root: string, generation: number): Promise<void>;
  };
  await internals.rebuildWatcher(root, internals.watcherGeneration);
  await writeFile(settingsPath, '{invalid again');
  watchers[1]!.emit('ready');
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  expect((await manager.softwarePromptState()).project.state).toBe('invalid-settings');
  await internals.rebuildWatcher(root, internals.watcherGeneration);
  await writeFile(settingsPath, valid);
  watchers[2]!.emit('ready');
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
  expect((await manager.softwarePromptState()).project.error).toBeNull();
  expect(await readFile(settingsPath, 'utf8')).toBe(valid);
  expect(await readFile(entryPath, 'utf8')).toBe(entry);
});

it('discards prompt inspection finishing after the same project is reopened', async () => {
  await mkdir(join(root, '.iris/default/issue'), { recursive: true });
  await writeFile(join(root, '.iris/settings.json'), JSON.stringify({ version: 1, agentContext: { entries: ['AGENTS.md'] } }));
  await manager.open(root);
  const internals = manager as unknown as {
    planProjectSettingsInit: () => Promise<unknown>;
    promptReconcileTail: Promise<void>;
  };
  let release!: () => void;
  let started = false;
  vi.spyOn(internals, 'planProjectSettingsInit').mockImplementationOnce(async () => {
    started = true;
    await new Promise<void>((resolve) => { release = resolve; });
    return { kind: 'conflict', conflicts: [{ path: 'AGENTS.md', text: 'stale conflict' }] };
  });
  watchers[0]!.emit('ready');
  await vi.waitFor(() => expect(started).toBe(true));
  await manager.open(root);
  const changed = vi.fn();
  manager.on('promptChanged', changed);
  release();
  await internals.promptReconcileTail;
  expect(changed).not.toHaveBeenCalled();
  expect((await manager.softwarePromptState()).project.conflicts).toEqual([]);
});

it('automatically recovers when initial watcher setup throws', async () => {
  const prepared = await manager.prepareOpen(root);
  const health = vi.fn();
  const changed = vi.fn();
  manager.on('healthChanged', health);
  manager.on('irisChanged', changed);
  vi.useFakeTimers();
  vi.mocked(chokidar.watch).mockImplementationOnce(() => { throw new Error('EMFILE'); });
  await manager.activatePrepared(prepared);
  expect(health).toHaveBeenCalledWith(expect.objectContaining({ domain: 'project-watcher', state: 'degraded' }));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(watchers).toHaveLength(1);
  watchers[0]!.emit('ready');
  expect(changed).toHaveBeenCalledWith({ projectRoot: root, changes: [], resync: 'watcher-ready' });
});

it('keeps retrying synchronous failures during recovery and cancels retries on close', async () => {
  await manager.open(root);
  vi.useFakeTimers();
  watchers[0]!.emit('error', new Error('watch unavailable'));
  vi.mocked(chokidar.watch).mockImplementationOnce(() => { throw new Error('EMFILE'); });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(watchers).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(watchers).toHaveLength(2);
  watchers[1]!.emit('error', new Error('unavailable again'));
  await manager.close();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(watchers).toHaveLength(2);
});

it('ignores late changes and errors from a replaced watcher in the same project', async () => {
  await manager.open(root);
  vi.useFakeTimers();
  watchers[0]!.emit('error', new Error('watch unavailable'));
  await vi.advanceTimersByTimeAsync(1_000);
  watchers[1]!.emit('ready');
  const changed = vi.fn();
  const health = vi.fn();
  manager.on('irisChanged', changed);
  manager.on('healthChanged', health);
  watchers[0]!.emit('unlink', join(root, '.iris/default/issue/kept.md'));
  watchers[0]!.emit('error', new Error('stale failure'));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(changed).not.toHaveBeenCalled();
  expect(health).not.toHaveBeenCalled();
  expect(watchers).toHaveLength(2);
  watchers[1]!.emit('change', join(root, '.iris/default/issue/kept.md'));
  await vi.advanceTimersByTimeAsync(150);
  expect(changed).toHaveBeenCalledWith({
    projectRoot: root,
    changes: [{ kind: 'change', path: '.iris/default/issue/kept.md' }],
  });
});

it('ignores callbacks from the previous generation when the same root is reopened', async () => {
  await manager.open(root);
  await manager.open(root);
  const changed = vi.fn();
  manager.on('irisChanged', changed);
  vi.useFakeTimers();
  watchers[0]!.emit('unlinkDir', join(root, '.iris/default/issue'));
  await vi.advanceTimersByTimeAsync(150);
  expect(changed).not.toHaveBeenCalled();
});

it('does not report a failed watcher as healthy when its delayed ready event arrives', async () => {
  await manager.open(root);
  vi.useFakeTimers();
  watchers[0]!.emit('error', new Error('initial crawl failed'));
  const health = vi.fn();
  const changed = vi.fn();
  manager.on('healthChanged', health);
  manager.on('irisChanged', changed);
  watchers[0]!.emit('ready');
  expect(health).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  watchers[1]!.emit('ready');
  expect(health).toHaveBeenCalledWith({ domain: 'project-watcher', state: 'healthy' });
});
