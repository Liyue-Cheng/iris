import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import chokidar from 'chokidar';
import { GitManager } from './git-manager';

vi.mock('chokidar', () => ({ default: { watch: vi.fn() } }));
vi.mock('./logger', () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));

const exec = promisify(execFile);
let root: string;
let manager: GitManager;
let watchers: (EventEmitter & { close: ReturnType<typeof vi.fn> })[];
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'iris-git-watch-retry-')));
  await exec('git', ['init', '--initial-branch=main'], { cwd: root, windowsHide: true });
  watchers = [];
  vi.mocked(chokidar.watch).mockReset().mockImplementation(() => {
    const watcher = Object.assign(new EventEmitter(), { close: vi.fn(async () => {}) });
    watchers.push(watcher);
    return watcher as unknown as ReturnType<typeof chokidar.watch>;
  });
  manager = new GitManager();
});
afterEach(async () => {
  await manager.close();
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
});

it('contains a synchronous watcher failure on the retry timer and retries again', async () => {
  const health = vi.fn();
  manager.on('healthChanged', health);
  await manager.open(root);
  vi.useFakeTimers();
  watchers[0]!.emit('error', new Error('watch unavailable'));
  vi.mocked(chokidar.watch).mockImplementationOnce(() => { throw new Error('EMFILE'); });
  await vi.advanceTimersByTimeAsync(1000);
  expect(health).toHaveBeenCalledWith(expect.objectContaining({ state: 'degraded', error: expect.objectContaining({ message: 'EMFILE' }) }));
  await vi.advanceTimersByTimeAsync(2000);
  expect(watchers).toHaveLength(2);
  watchers[1]!.emit('ready');
});

it('keeps the subscription recoverable when initial watcher setup throws', async () => {
  const health = vi.fn();
  manager.on('healthChanged', health);
  vi.mocked(chokidar.watch).mockImplementationOnce(() => { throw new Error('EMFILE'); });
  await expect(manager.open(root)).resolves.toBeUndefined();
  expect(health).toHaveBeenCalledWith(expect.objectContaining({ state: 'degraded' }));
  // Closing during the outage removes the shared entry and its retry timer.
  await manager.close();
  await manager.open(root);
  expect(watchers).toHaveLength(1);
});
