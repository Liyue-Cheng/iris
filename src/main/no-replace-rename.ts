/**
 * Move a file without ever replacing an existing target.
 *
 * `fs.rename` silently replaces an existing file on every platform, so a
 * "target is free" check followed by `rename` can destroy a document that
 * appeared in between (another window, an agent, a sync tool). Creating a
 * hard link fails with EEXIST when the target exists, atomically, on NTFS,
 * APFS and the usual Linux file systems; the source name is removed only
 * after the link succeeded.
 *
 * File systems without hard links (FAT/exFAT, some network shares) fall back
 * to an existence check followed by `rename`. Callers hold the project
 * structure lock, so on that path only writers outside Iris can still race.
 */
import { promises as fs } from 'node:fs';
import { logger } from './logger';

/** Errors meaning "this file system cannot hard-link here", not "target taken". */
const LINK_UNSUPPORTED = new Set([
  'EXDEV',
  'EPERM',
  'EACCES',
  'ENOTSUP',
  'EOPNOTSUPP',
  'ENOSYS',
  'EMLINK',
  'EINVAL',
  'EISDIR',
  'UNKNOWN',
]);

export class TargetExistsError extends Error {
  readonly code = 'EEXIST';
  constructor(readonly target: string) {
    super(`target already exists: ${target}`);
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * Rename file `from` to `to`, refusing (TargetExistsError) when `to` exists.
 * Returns which strategy moved the file.
 */
export async function renameNoReplace(from: string, to: string): Promise<'link' | 'rename'> {
  try {
    await fs.link(from, to);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    if (code === 'EEXIST') throw new TargetExistsError(to);
    if (code === 'ENOENT' || !LINK_UNSUPPORTED.has(code)) throw err;
    logger.info('project', `hard link unavailable (${code}); moving ${from} -> ${to} by checked rename`);
    if (await pathExists(to)) throw new TargetExistsError(to);
    await fs.rename(from, to);
    return 'rename';
  }
  try {
    await fs.unlink(from);
  } catch (err) {
    // The source is still in place; drop the second name so nothing moved.
    await fs.unlink(to).catch(() => {});
    throw err;
  }
  return 'link';
}

/** Claim a directory name: fails with TargetExistsError when anything is there. */
export async function mkdirNoReplace(path: string): Promise<void> {
  try {
    await fs.mkdir(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new TargetExistsError(path);
    throw err;
  }
}
