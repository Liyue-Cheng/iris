import { promises as fs } from 'node:fs';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { isValidWorkspacePath, parseDocPath } from '@shared/layout';
import type { PathListEntry, WorkspaceQuickAccess } from '@shared/types';

export const ARTIFACTS_FILE = 'artifacts.txt';
export const QUICK_ACCESS_FILE = 'quick-access.txt';

// Keep discovery in sync with reads through the canonical list name. On
// case-sensitive hosts a differently cased file can be an unrelated resource.
export function matchesListName(name: string, canonical: string): boolean {
  return name === canonical || ((process.platform === 'win32' || process.platform === 'darwin') &&
    name.toLowerCase() === canonical);
}

// Only these two locations have list semantics. A nested artifacts.txt in
// an imported directory is a resource, not another index.
export function isPathListFile(file: string): boolean {
  const parts = file.split('/');
  if (parts.length === 3 && matchesListName(parts[2]!, QUICK_ACCESS_FILE)) {
    return isValidWorkspacePath(parts.slice(0, 2).join('/'));
  }
  return parts.length >= 5 && matchesListName(parts.at(-1)!, ARTIFACTS_FILE) &&
    parts.findIndex(part => part.toLowerCase().endsWith('.assets')) === parts.length - 2 &&
    !!parseDocPath(parts.slice(0, -1).join('/'));
}

export function storedPathFor(projectRoot: string, absolute: string): string {
  if (!isInside(projectRoot, absolute)) return absolute;
  const stored = relative(projectRoot, absolute).split(sep).join('/') || '.';
  return stored.startsWith('#') ? `./${stored}` : stored;
}

export function appendPath(raw: string, stored: string): string {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  return raw + (raw && !raw.endsWith('\n') ? eol : '') + stored + eol;
}

// One visible row can stand for multiple spellings of the same target.
// Keep the BOM and each unrelated line verbatim, even with mixed endings.
export function removePath(raw: string, root: string, stored: string): string {
  return replacePath(raw, root, stored, null);
}

/** Replace a visible row in place, coalescing aliases and keeping its line ending. */
export function replacePath(raw: string, root: string, stored: string, replacement: string | null): string {
  const target = resolveStoredPath(root, stored).absolutePath;
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  let replaced = false;
  return bom + raw.slice(bom.length).split(/(?<=\n)/).map(line => {
    const value = line.trim();
    if (!value || value.startsWith('#')) return line;
    const resolved = resolveStoredPath(root, value).absolutePath;
    if (resolved && target ? pathKey(resolved) !== pathKey(target) : value !== stored) return line;
    if (replaced || replacement === null) return '';
    replaced = true;
    return line.replace(value, () => replacement);
  }).join('');
}

export function pathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

export async function parsePathList(
  raw: string,
  projectRoot: string,
  withTimestamps = false,
): Promise<Pick<WorkspaceQuickAccess, 'entries' | 'diagnostics'>> {
  const entries: PathListEntry[] = [];
  const diagnostics: WorkspaceQuickAccess['diagnostics'] = [];
  const seen = new Set<string>();
  const lines = raw.split(/\r?\n/);
  for (let line = 0; line < lines.length; line += 1) {
    const storedPath = (lines[line] ?? '').replace(/^\uFEFF/, '').trim();
    if (!storedPath || storedPath.startsWith('#')) continue;
    const resolved = resolveStoredPath(projectRoot, storedPath);
    if (!resolved.absolutePath) {
      const entry = invalidEntry(storedPath, line, resolved.error);
      entries.push(entry);
      diagnostics.push({ line, message: entry.error ?? 'invalid' });
      continue;
    }
    const key = pathKey(resolved.absolutePath);
    if (seen.has(key)) continue;
    seen.add(key);
    let stat: Awaited<ReturnType<typeof fs.stat>> | null = null;
    let error: PathListEntry['error'] = null;
    try {
      stat = await fs.stat(resolved.absolutePath);
    } catch (cause) {
      error = isNotFound(cause) ? 'missing' : 'unreadable';
    }
    const entry = makeEntry(storedPath, resolved.absolutePath, line, stat, error);
    if (withTimestamps && stat) entry.modifiedAt = Number(stat.mtimeMs);
    entries.push(entry);
    if (entry.error) diagnostics.push({ line, message: entry.error });
  }
  return { entries, diagnostics };
}

// Native pickers and drops supply absolute paths even for project files.
// Only the input boundary accepts those. On disk every project target is relative.
export function resolveStoredPath(projectRoot: string, storedPath: string): ReturnType<typeof resolveInputPath> {
  const result = resolveInputPath(projectRoot, storedPath);
  if (result.absolutePath && isAbsolute(storedPath) && isInside(projectRoot, result.absolutePath)) {
    return { absolutePath: null, error: 'invalid' };
  }
  return result;
}

export function resolveInputPath(
  projectRoot: string,
  storedPath: string,
): { absolutePath: string | null; error: PathListEntry['error'] } {
  if (/\u0000/.test(storedPath)) return { absolutePath: null, error: 'invalid' };
  if ((process.platform !== 'win32' && /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(storedPath)) ||
      (process.platform === 'win32' && /^\/(?!\/)/.test(storedPath))) {
    return { absolutePath: null, error: 'unsupported-platform' };
  }
  try {
    const absolutePath = resolve(projectRoot, storedPath);
    if (!isAbsolute(storedPath) && !isInside(projectRoot, absolutePath)) {
      return { absolutePath: null, error: 'invalid' };
    }
    return {
      absolutePath,
      error: null,
    };
  } catch {
    return { absolutePath: null, error: 'invalid' };
  }
}

export function makeEntry(
  storedPath: string,
  absolutePath: string,
  line: number,
  stat: Awaited<ReturnType<typeof fs.stat>> | null,
  error: PathListEntry['error'] = null,
): PathListEntry {
  const kind = stat?.isDirectory() ? 'directory' : stat?.isFile() ? 'file' : null;
  return {
    storedPath,
    absolutePath,
    name: basename(absolutePath) || absolutePath,
    ...(stat?.isFile() ? { size: Number(stat.size) } : {}),
    kind,
    exists: kind !== null,
    line,
    error: error ?? (kind === null ? 'invalid' : null),
  };
}

function invalidEntry(
  storedPath: string,
  line: number,
  error: PathListEntry['error'],
): PathListEntry {
  return {
    storedPath,
    absolutePath: null,
    name: basename(storedPath.replace(/\\/g, '/')) || storedPath,
    kind: null,
    exists: false,
    line,
    error: error ?? 'invalid',
  };
}

