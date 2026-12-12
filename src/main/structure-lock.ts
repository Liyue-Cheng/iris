/**
 * Project-level structure lock (main process).
 *
 * Every Iris-initiated change to the shape of a project's `.iris/` tree —
 * creating, deleting or moving documents and sections, writing document
 * bodies, touching a document's companion folder — runs under one lock per
 * project root. Check-then-act sequences ("the target does not exist yet, so
 * rename onto it") are only sound while no other Iris operation can run in
 * between; renderer-side CPU resources only order one window's queue, so they
 * cannot be the guarantee.
 *
 * The lock is module-level and keyed by the project's resolved path, so two
 * windows (two ProjectManager instances) on the same project share it.
 * Agents and external tools do not take it; the no-replace primitives in
 * `no-replace-rename.ts` are what stop those from being overwritten.
 */
import { resolve } from 'node:path';

const tails = new Map<string, Promise<void>>();

/**
 * Computed synchronously so the lock is queued in call order. Project roots
 * reach ProjectManager already resolved; case is folded where the usual file
 * systems are case-insensitive. (Two windows reaching one project through
 * different symlinks would not share the lock — no-replace moves still keep
 * their files safe.)
 */
function lockKey(root: string): string {
  const key = resolve(root);
  return process.platform === 'win32' || process.platform === 'darwin' ? key.toLowerCase() : key;
}

/** Run `fn` while holding the structure lock of `root` (FIFO, not reentrant). */
export async function withStructureLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const key = lockKey(root);
  const previous = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const tail = previous.then(() => held);
  tails.set(key, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

// Watchers in every window must defer removals until moves and any
// rollback finish. The lock owner retargets sessions before the next tick.
export function structureBusy(root: string): boolean {
  return tails.has(lockKey(root));
}

/** Test hook: number of project roots with a held or queued lock. */
export function structureLockCount(): number {
  return tails.size;
}
