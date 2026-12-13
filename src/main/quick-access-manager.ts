import { promises as fs, type Dirent } from 'node:fs';
import {
  join,
  normalize,
  resolve,
  sep,
} from 'node:path';
import type {
  QuickAccessChildIdentity,
  DirectoryChild,
  DirectoryListing,
  QuickAccessMove,
  PathListEntry,
  QuickAccessIdentity,
  WorkspaceQuickAccess,
} from '@shared/types';
import { writeFileAtomic } from './atomic-write';
import { isValidWorkspacePath } from '@shared/layout';

import { makeEntry, appendPath, removePath, parsePathList, storedPathFor, QUICK_ACCESS_FILE, pathKey, resolveInputPath, isInside } from './path-list';
/** Items shown per expanded directory level; the rest is reported as a count. */
export const DIRECTORY_LIST_LIMIT = 500;

export class QuickAccessError extends Error {
  constructor(
    public readonly code:
      | 'InvalidPayload'
      | 'ReadFailed'
      | 'WriteConflict'
      | 'WriteFailed'
      | 'NotFound',
    message: string,
  ) {
    super(`[QuickAccessManager] ${code}: ${message}`);
    this.name = 'QuickAccessError';
  }
}

export class QuickAccessManager {
  async list(projectRoot: string, workspacePath: string): Promise<WorkspaceQuickAccess> {
    const workspaceAbs = await requireWorkspace(projectRoot, workspacePath);
    const manifestPath = portable(join(workspacePath, QUICK_ACCESS_FILE));
    const manifestAbs = join(workspaceAbs, QUICK_ACCESS_FILE);
    let raw: string;
    try {
      raw = await readPlainFile(manifestAbs);
    } catch (error) {
      if (isNotFound(error)) {
        return { workspacePath, manifestPath, exists: false, entries: [], diagnostics: [] };
      }
      return {
        workspacePath,
        manifestPath,
        exists: true,
        entries: [],
        diagnostics: [{ line: null, message: messageFor(error) }],
      };
    }
    return {
      workspacePath,
      manifestPath,
      exists: true,
      ...(await parsePathList(raw, projectRoot)),
    };
  }

  async add(
    projectRoot: string,
    workspacePath: string,
    targetPath: string,
  ): Promise<PathListEntry> {
    const workspaceAbs = await requireWorkspace(projectRoot, workspacePath);
    const rawTarget = (targetPath ?? '').trim();
    if (!rawTarget || /[\r\n\u0000]/.test(rawTarget)) {
      throw new QuickAccessError('InvalidPayload', 'Path must be one non-empty line');
    }
    const { absolutePath: absolute } = resolveInputPath(projectRoot, rawTarget);
    if (!absolute) throw new QuickAccessError('InvalidPayload', 'Use a project-relative or absolute path');
    const stat = await fs.stat(absolute).catch(() => null);
    if (!stat || (!stat.isFile() && !stat.isDirectory())) {
      throw new QuickAccessError('InvalidPayload', `Target does not exist: ${rawTarget}`);
    }

    const manifestAbs = join(workspaceAbs, QUICK_ACCESS_FILE);
    const current = await readManifest(manifestAbs);
    const parsed = await parsePathList(current, projectRoot);
    const existing = parsed.entries.find((entry) => samePath(entry.absolutePath, absolute));
    if (existing) return existing;

    const storedPath = storedPathFor(projectRoot, absolute);
    const next = appendPath(current, storedPath);
    await saveManifest(manifestAbs, current, next);
    return makeEntry(storedPath, absolute, lineCountBeforeAppend(current), stat);
  }

  async remove(projectRoot: string, identity: QuickAccessIdentity): Promise<void> {
    const workspaceAbs = await requireWorkspace(projectRoot, identity.workspacePath);
    const manifestAbs = join(workspaceAbs, QUICK_ACCESS_FILE);
    const current = await readManifestRequired(manifestAbs);
    const actual = current.split(/\r?\n/)[identity.line]?.trim();
    if (actual !== identity.storedPath) {
      throw new QuickAccessError('WriteConflict', 'quick-access.txt changed; refresh before removing');
    }
    const next = removePath(current, projectRoot, identity.storedPath);
    await saveManifest(manifestAbs, current, next);
  }

  /**
   * Reorder one entry line relative to another. Only entry lines trade
   * places: comments and blank lines keep their physical positions, and the
   * BOM, EOL style and trailing newline survive. Both the source and the
   * anchor are compare-and-swap checked against the current file.
   */
  async move(projectRoot: string, request: QuickAccessMove): Promise<void> {
    const { source, target, placement } = request ?? ({} as QuickAccessMove);
    if (!source || !target || (placement !== 'before' && placement !== 'after')) {
      throw new QuickAccessError('InvalidPayload', 'Move needs a source, a target and a placement');
    }
    const workspaceAbs = await requireWorkspace(projectRoot, source.workspacePath);
    const manifestAbs = join(workspaceAbs, QUICK_ACCESS_FILE);
    const current = await readManifestRequired(manifestAbs);
    const hasBom = current.startsWith('﻿');
    const body = hasBom ? current.slice(1) : current;
    const eol = body.includes('\r\n') ? '\r\n' : '\n';
    const hadFinalEol = /\r?\n$/.test(body);
    const lines = body.split(/\r?\n/);
    if (hadFinalEol) lines.pop();
    const entryAt = (line: number): string | null => {
      const value = lines[line]?.trim();
      return value && !value.startsWith('#') ? value : null;
    };
    if (
      !Number.isInteger(source.line) || !Number.isInteger(target.line) ||
      entryAt(source.line) !== source.storedPath ||
      entryAt(target.line) !== target.storedPath
    ) {
      throw new QuickAccessError('WriteConflict', 'quick-access.txt changed; refresh before reordering');
    }
    if (source.line === target.line) return;

    const slots = lines.flatMap((_, line) => (entryAt(line) === null ? [] : [line]));
    const order = slots.filter((line) => line !== source.line);
    const anchor = order.indexOf(target.line);
    order.splice(anchor + (placement === 'after' ? 1 : 0), 0, source.line);
    if (order.every((line, index) => line === slots[index])) return;

    const next = lines.slice();
    slots.forEach((slot, index) => {
      next[slot] = lines[order[index]!]!;
    });
    const text = `${hasBom ? '﻿' : ''}${next.join(eol)}${hadFinalEol ? eol : ''}`;
    await saveManifest(manifestAbs, current, text);
  }

  /**
   * Resolve a path at or below a registered entry. The child path is a
   * portable relative path; '..', absolute segments and symlinks that leave
   * the entry's real directory are refused, so a crafted request cannot
   * reach anything that quick-access.txt does not already name.
   */
  async resolveChild(
    projectRoot: string,
    identity: QuickAccessChildIdentity,
  ): Promise<{ entry: PathListEntry; absolutePath: string; kind: 'file' | 'directory' | 'other' }> {
    const segments = childSegments(identity.childPath);
    const entry = await this.resolve(projectRoot, identity);
    if (segments.length === 0) {
      return { entry, absolutePath: entry.absolutePath!, kind: entry.kind! };
    }
    if (entry.kind !== 'directory') {
      throw new QuickAccessError('InvalidPayload', 'Only directory entries have children');
    }
    const absolutePath = join(entry.absolutePath!, ...segments);
    let realRoot: string;
    let realChild: string;
    try {
      [realRoot, realChild] = await Promise.all([
        fs.realpath(entry.absolutePath!),
        fs.realpath(absolutePath),
      ]);
    } catch (error) {
      throw new QuickAccessError(isNotFound(error) ? 'NotFound' : 'ReadFailed', messageFor(error));
    }
    if (!isInside(realRoot, realChild)) {
      throw new QuickAccessError('InvalidPayload', `Path leaves the pinned directory: ${identity.childPath}`);
    }
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(realChild);
    } catch (error) {
      throw new QuickAccessError(isNotFound(error) ? 'NotFound' : 'ReadFailed', messageFor(error));
    }
    return {
      entry,
      absolutePath,
      kind: stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other',
    };
  }

  /** One level of a directory entry: directories first, then names in natural order. */
  async listDir(
    projectRoot: string,
    identity: QuickAccessChildIdentity,
    limit = DIRECTORY_LIST_LIMIT,
  ): Promise<DirectoryListing> {
    const resolved = await this.resolveChild(projectRoot, identity);
    if (resolved.kind !== 'directory') {
      throw new QuickAccessError('InvalidPayload', `Not a directory: ${identity.childPath || identity.storedPath}`);
    }
    return listDirectory(resolved.absolutePath, identity.childPath, limit);
  }

  async resolve(projectRoot: string, identity: QuickAccessIdentity): Promise<PathListEntry> {
    const inventory = await this.list(projectRoot, identity.workspacePath);
    const entry = inventory.entries.find(
      (candidate) => candidate.line === identity.line && candidate.storedPath === identity.storedPath,
    );
    if (!entry) throw new QuickAccessError('WriteConflict', 'quick-access.txt changed; refresh and retry');
    if (!entry.exists || !entry.absolutePath || !entry.kind) {
      throw new QuickAccessError('NotFound', `Quick Access path is unavailable: ${identity.storedPath}`);
    }
    return entry;
  }
}

async function requireWorkspace(projectRoot: string, workspacePath: string): Promise<string> {
  const portablePath = workspacePath.replace(/\\/g, '/');
  if (!isValidWorkspacePath(portablePath)) {
    throw new QuickAccessError('InvalidPayload', `Not an Iris workspace path: ${workspacePath}`);
  }
  const absolute = resolveInside(projectRoot, portablePath);
  const stat = await fs.lstat(absolute).catch(() => null);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) {
    throw new QuickAccessError('InvalidPayload', `Workspace is unavailable: ${workspacePath}`);
  }
  return absolute;
}

function resolveInside(root: string, relPath: string): string {
  const absolute = normalize(resolve(root, relPath));
  if (absolute !== root && !absolute.startsWith(root + sep)) {
    throw new QuickAccessError('InvalidPayload', `Path leaves the project: ${relPath}`);
  }
  return absolute;
}

async function readPlainFile(path: string): Promise<string> {
  if (!(await fs.lstat(path)).isFile()) throw new QuickAccessError('ReadFailed', 'Invalid Quick Access list');
  return fs.readFile(path, 'utf8');
}

async function saveManifest(path: string, before: string, after: string): Promise<void> {
  try {
    await writeFileAtomic(path, after, {
      validateBeforeReplace: async () => {
        if (await readManifest(path) !== before) {
          throw new QuickAccessError('WriteConflict', 'quick-access.txt changed. Refresh and retry.');
        }
      },
    });
  } catch (error) {
    if (error instanceof QuickAccessError) throw error;
    throw new QuickAccessError('WriteFailed', messageFor(error));
  }
}

async function readManifest(path: string): Promise<string> {
  try {
    return await readPlainFile(path);
  } catch (error) {
    if (isNotFound(error)) return '';
    throw new QuickAccessError('ReadFailed', messageFor(error));
  }
}

async function readManifestRequired(path: string): Promise<string> {
  try {
    return await readPlainFile(path);
  } catch (error) {
    throw new QuickAccessError(isNotFound(error) ? 'WriteConflict' : 'ReadFailed', messageFor(error));
  }
}

const childNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compareDirChildren(left: DirectoryChild, right: DirectoryChild): number {
  const leftRank = left.kind === 'directory' ? 0 : 1;
  const rightRank = right.kind === 'directory' ? 0 : 1;
  return leftRank - rightRank ||
    childNameCollator.compare(left.name, right.name) ||
    (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}

export function childSegments(childPath: unknown): string[] {
  if (typeof childPath !== 'string') {
    throw new QuickAccessError('InvalidPayload', 'childPath must be a string');
  }
  if (childPath === '') return [];
  const segments = childPath.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || /[\\:\u0000]/.test(segment)) {
      throw new QuickAccessError('InvalidPayload', `Invalid child path: ${childPath}`);
    }
  }
  return segments;
}

function samePath(left: string | null, right: string): boolean {
  return left !== null && pathKey(left) === pathKey(right);
}

function lineCountBeforeAppend(raw: string): number {
  if (raw === '') return 0;
  return raw.split(/\r?\n/).length - (/\r?\n$/.test(raw) ? 1 : 0);
}

function portable(path: string): string {
  return path.split(sep).join('/');
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function listDirectory(absolutePath: string, childPath: string, limit = DIRECTORY_LIST_LIMIT): Promise<DirectoryListing> {
  let dirents: Dirent[];
  try {
    dirents = await fs.readdir(absolutePath, { withFileTypes: true });
  } catch (error) {
    throw new QuickAccessError(isNotFound(error) ? 'NotFound' : 'ReadFailed', messageFor(error));
  }
  const prefix = childSegments(childPath).join('/');
  const children = dirents.map((dirent): DirectoryChild => {
    const childAbsolute = join(absolutePath, dirent.name);
    const kind: DirectoryChild['kind'] = dirent.isDirectory() ? 'directory' : dirent.isFile() ? 'file' : 'other';
    return {
      name: dirent.name,
      childPath: prefix ? `${prefix}/${dirent.name}` : dirent.name,
      absolutePath: childAbsolute,
      kind,
    };
  });
  children.sort(compareDirChildren);
  return {
    childPath: prefix,
    children: children.slice(0, Math.max(0, limit)),
    total: children.length,
    truncated: children.length > limit,
  };
}
