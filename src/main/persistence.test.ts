import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { JsonStore } from './persistence';
import { writeFileAtomic } from './atomic-write';

vi.mock('./atomic-write', () => ({ writeFileAtomic: vi.fn() }));
vi.mock('./logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
let store: JsonStore<{ revision: number }>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(writeFileAtomic).mockReset();
  store = new JsonStore('settings.json');
});
afterEach(() => { store.destroy(); vi.useRealTimers(); });

it('retries the last value after a disk write failed instead of falsely reporting durability', async () => {
  vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error('ENOSPC')).mockResolvedValue(undefined);
  store.set({ revision: 1 });
  await expect(store.flush()).rejects.toThrow('ENOSPC');
  await expect(store.flush()).resolves.toBeUndefined();
  expect(writeFileAtomic).toHaveBeenCalledTimes(2);
  expect(vi.mocked(writeFileAtomic).mock.calls.map((call) => JSON.parse(call[1] as string))).toEqual([
    { revision: 1 }, { revision: 1 },
  ]);
});

it('all concurrent flush callers wait for values queued during an earlier write', async () => {
  const first = deferred();
  const latest = deferred();
  vi.mocked(writeFileAtomic).mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise);
  store.set({ revision: 1 });
  const a = store.flush();
  store.set({ revision: 2 });
  const b = store.flush();
  const settled = vi.fn();
  void b.then(settled);
  first.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(writeFileAtomic).toHaveBeenCalledTimes(2);
  expect(settled).not.toHaveBeenCalled();
  latest.resolve();
  await Promise.all([a, b]);
  expect(settled).toHaveBeenCalledOnce();
});

it('a failed write preserves a newer queued value and rejects every waiting flush', async () => {
  const first = deferred();
  vi.mocked(writeFileAtomic).mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
  store.set({ revision: 1 });
  const a = store.flush();
  store.set({ revision: 2 });
  const b = store.flush();
  const results = Promise.allSettled([a, b]);
  first.reject(new Error('disk unavailable'));
  expect((await results).map((result) => result.status)).toEqual(['rejected', 'rejected']);
  await store.flush();
  expect(JSON.parse(vi.mocked(writeFileAtomic).mock.calls.at(-1)![1] as string)).toEqual({ revision: 2 });
});

it('debounced write failures remain retryable by the final explicit flush', async () => {
  vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error('EIO')).mockResolvedValue(undefined);
  store.set({ revision: 1 });
  await vi.advanceTimersByTimeAsync(500);
  await store.flush();
  expect(writeFileAtomic).toHaveBeenCalledTimes(2);
});
