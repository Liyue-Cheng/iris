import { randomUUID } from 'node:crypto';
import { promises as fs, renameSync, rmSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface AtomicWriteOptions {
  /** Never replace a concurrently created target, even without hard links. */
  createOnly?: boolean;
  encoding?: BufferEncoding;
  beforeReplace?: () => Promise<void>;
  /** Read-only conflict check, repeated before every replacement attempt. */
  validateBeforeReplace?: () => Promise<void>;
}

// File systems and network providers report unsupported links differently.
// A taken name (EEXIST) must always remain a conflict.
const LINK_UNSUPPORTED = new Set([
  'EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK', 'EINVAL', 'EISDIR', 'UNKNOWN',
]);

export function hardLinkUnavailable(error: unknown): boolean {
  return LINK_UNSUPPORTED.has((error as NodeJS.ErrnoException).code ?? '');
}

async function publishNewFile(temp: string, target: string): Promise<void> {
  try {
    await fs.link(temp, target);
  } catch (error) {
    if (!hardLinkUnavailable(error)) throw error;
    // Unlike rename, an exclusive copy cannot clobber a late creator. The
    // fallback may be visible during copying, so guides are read back after it.
    await fs.copyFile(temp, target, fs.constants.COPYFILE_EXCL);
  }
}

/** Build a unique same-directory path whose final extension identifies it as temporary. */
export function siblingTempPath(target: string): string {
  return `${target}.${process.pid}.${randomUUID()}.tmp`;
}

/** Keep a file's semantic extension last when adding a numbered rotation suffix. */
export function rotatedFilePath(target: string, generation = 1): string {
  const extension = extname(target);
  if (!extension) return `${target}.${generation}`;
  return `${target.slice(0, -extension.length)}.${generation}${extension}`;
}

/** Rotate one generation while keeping the semantic extension stable. */
export function rotateFileOnce(target: string): string {
  const rotated = rotatedFilePath(target);
  rmSync(rotated, { force: true });
  renameSync(target, rotated);
  return rotated;
}

/** Write, fsync, and replace through a uniquely owned sibling temp file. */
export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await fs.mkdir(dirname(target), { recursive: true });
  const temp = siblingTempPath(target);
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  let ownsTemp = false;

  try {
    handle = await fs.open(temp, 'wx');
    ownsTemp = true;
    if (typeof data === 'string') await handle.writeFile(data, options.encoding ?? 'utf8');
    else await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;

    await options.beforeReplace?.();
    // Windows readers and virus scanners can briefly deny replacement. Keep
    // the old file intact and retry the rename, never delete it as a fallback.
    for (let attempt = 0; ; attempt += 1) {
      await options.validateBeforeReplace?.();
      try {
        if (options.createOnly) {
          await publishNewFile(temp, target);
        } else {
          await fs.rename(temp, target);
        }
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform !== 'win32' || attempt >= 4 ||
          (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw error;
        await delay(50 * (attempt + 1));
      }
    }
    ownsTemp = false;
    // Publication already succeeded. A busy temporary name must never cause
    // the create-only operation (or its precondition) to be attempted again.
    if (options.createOnly) {
      await fs.unlink(temp).catch(async () => {
        await delay(50);
        await fs.unlink(temp).catch(() => {});
      });
    }
  } catch (err) {
    await handle?.close().catch(() => {});
    if (ownsTemp) await fs.unlink(temp).catch(() => {});
    throw err;
  }
}
