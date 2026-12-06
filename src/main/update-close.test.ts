import { expect, it, vi } from 'vitest';
import { prepareUpdateClose } from './update-close';

it('does not stop any window when another window refuses to save', async () => {
  const commit = vi.fn(); const resume = vi.fn(); const confirm = vi.fn();
  expect(await prepareUpdateClose({ windows: [1, 2], flush: async (w) => w === 1,
    unchanged: () => true, confirm, commit, resume })).toBe(false);
  expect(commit).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled(); expect(resume).toHaveBeenCalledOnce();
});
it('waits for all windows before confirming and cleaning up', async () => {
  const order: string[] = [];
  let finish!: (ok: boolean) => void;
  const result = prepareUpdateClose({ windows: [1, 2],
    flush: async (w) => w === 1 ? true : new Promise<boolean>((resolve) => { finish = resolve; }),
    unchanged: () => true, confirm: () => { order.push('confirm'); return true; },
    commit: async () => { order.push('cleanup'); }, resume: vi.fn(),
  });
  expect(order).toEqual([]); finish(true); expect(await result).toBe(true);
  expect(order).toEqual(['confirm', 'cleanup']);
});
it.each(['cancel', 'changed', 'failure'])('resumes windows on %s', async (reason) => {
  const commit = vi.fn(async () => { if (reason === 'failure') throw new Error('settings write failed'); });
  const resume = vi.fn();
  const result = prepareUpdateClose({ windows: [1], flush: async () => true,
    unchanged: () => reason !== 'changed', confirm: () => reason !== 'cancel', commit, resume });
  if (reason === 'failure') await expect(result).rejects.toThrow('settings write failed');
  else { expect(await result).toBe(false); expect(commit).not.toHaveBeenCalled(); }
  expect(resume).toHaveBeenCalledOnce();
});

it('does not clean up when a window changes while the confirmation dialog is open', async () => {
  let current = true;
  const commit = vi.fn();
  const resume = vi.fn();
  expect(await prepareUpdateClose({
    windows: [1, 2], flush: async () => true, unchanged: () => current,
    confirm: () => { current = false; return true; }, commit, resume,
  })).toBe(false);
  expect(commit).not.toHaveBeenCalled();
  expect(resume).toHaveBeenCalledOnce();
});

it('waits for every pending flush before resuming after a rejected flush', async () => {
  let finish!: (ok: boolean) => void;
  const commit = vi.fn();
  const resume = vi.fn();
  const failure = new Error('renderer unavailable');
  const result = prepareUpdateClose({
    windows: [1, 2],
    flush: (window) => window === 1 ? Promise.reject(failure) : new Promise((resolve) => { finish = resolve; }),
    unchanged: () => true, confirm: () => true, commit, resume,
  });
  const rejected = expect(result).rejects.toBe(failure);
  await Promise.resolve();
  await Promise.resolve();
  expect(resume).not.toHaveBeenCalled();
  finish(true);
  await rejected;
  expect(resume).toHaveBeenCalledOnce();
  expect(commit).not.toHaveBeenCalled();
});

it('flushes remaining windows even when a flush throws synchronously', async () => {
  const flushed: number[] = [];
  const commit = vi.fn();
  const resume = vi.fn();
  await expect(prepareUpdateClose({
    windows: [1, 2],
    flush: (window) => {
      flushed.push(window);
      if (window === 1) throw new Error('destroyed window');
      return Promise.resolve(true);
    },
    unchanged: () => true, confirm: () => true, commit, resume,
  })).rejects.toThrow('destroyed window');
  expect(flushed).toEqual([1, 2]);
  expect(commit).not.toHaveBeenCalled();
  expect(resume).toHaveBeenCalledOnce();
});
