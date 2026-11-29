/**
 * @file src/main/iris-scanner.ts
 * @purpose The protocol's read side — project the .iris/ tree into the
 *   workspace/type/doc data model. This is the deterministic rendering
 *   layer's load-bearing wall (software-definition.md §2/§3):
 *
 *   - Name-is-type, recursive: a folder named status/issue/report/misc at
 *     ANY depth is a typed folder; a doc's type comes from its NEAREST
 *     enclosing typed folder.
 *   - Workspaces are inferred, never declared: any folder containing at
 *     least one typed folder is a workspace. `.iris/` is the root workspace.
 *   - A doc belongs to the nearest enclosing workspace.
 *
 *   Keys are hard (folder names, frontmatter keys parsed literally); values
 *   are soft (`status:` etc. pass through verbatim — no validation here,
 *   constraints live in the prose spec, not the type system).
 *
 * Pure logic + fs reads only. No watching, no state — that's
 * project-manager's job. Unit-tested against fixtures/sample-project.
 */
import { promises as fs } from 'node:fs';
import { basename, join, sep } from 'node:path';
import matter from 'gray-matter';
import {
  extractTodos,
  looksLikeFrontmatterHeader,
  splitFrontmatter,
  stripFrontmatterPrefix,
} from '@shared/markdown-utils';
import { docFormatOf, isIrisDocFileName, readHtmlDocMetadata } from '@shared/html-doc';
import {
  DOC_TYPES,
  type DocType,
  type IrisDoc,
  type IrisScanResult,
  type IrisWorkspace,
  type RawTreeNode,
} from '@shared/types';
import { logger } from './logger';
import { ExternalPathManager } from './external-path-manager';

const IRIS_DIR = '.iris';
const externalPathManager = new ExternalPathManager();

function isDocType(name: string): name is DocType {
  return (DOC_TYPES as readonly string[]).includes(name);
}

/** Companion asset directories are opaque leaves to the PM projection. */
function isAssetDir(name: string): boolean {
  return name.toLowerCase().endsWith('.assets');
}

/** Project-relative path with forward slashes (protocol portable form). */
function toRel(projectRoot: string, absPath: string): string {
  return absPath.slice(projectRoot.length + 1).split(sep).join('/');
}

interface DirListing {
  dirs: { name: string; abs: string }[];
  files: { name: string; abs: string }[];
}

async function listDir(abs: string): Promise<DirListing> {
  const out: DirListing = { dirs: [], files: [] };
  let entries;
  try {
    entries = await fs.readdir(abs, { withFileTypes: true });
  } catch (err) {
    logger.warn('scanner', `readdir failed for ${abs}`, err);
    return out;
  }
  for (const e of entries) {
    const child = join(abs, e.name);
    if (e.isDirectory()) out.dirs.push({ name: e.name, abs: child });
    else if (e.isFile()) out.files.push({ name: e.name, abs: child });
  }
  return out;
}

interface ParsedFrontmatter {
  frontmatter: Record<string, unknown> | null;
  broken: boolean;
}

/**
 * Parse frontmatter tolerantly. Broken YAML degrades to "no metadata" with
 * the broken flag set — the doc still shows up (degrade loudly-visible,
 * never swallow silently). Pure function, no logging — callers attach the
 * file path to any warning (a pathless YAML error blames the wrong doc).
 *
 * Fence detection is shared with the renderer (`splitFrontmatter`) so the
 * scanner and the editor always agree on where the header ends. A header we
 * cannot split off is reported as broken instead of silently ignored: the
 * editor must not later treat it as body text and rewrite it.
 */
export function parseFrontmatter(text: string): ParsedFrontmatter {
  const { fmBlock } = splitFrontmatter(text);
  if (fmBlock === '') {
    return { frontmatter: null, broken: looksLikeFrontmatterHeader(text) };
  }
  try {
    // Always pass an options object: gray-matter's no-options path writes
    // its cache BEFORE parsing, so a file whose YAML throws poisons the
    // cache and every later parse of the same content silently "succeeds"
    // with empty data. Any options object bypasses that cache entirely.
    const parsed = matter(stripFrontmatterPrefix(fmBlock), {});
    const data = parsed.data as Record<string, unknown>;
    return {
      frontmatter: Object.keys(data).length > 0 ? data : null,
      broken: false,
    };
  } catch {
    return { frontmatter: null, broken: true };
  }
}

/** Warn once per (path, mtime) — rescans are frequent, log spam isn't useful. */
const warnedBrokenFm = new Map<string, number>();

function warnBrokenFrontmatter(relPath: string, mtimeMs: number): void {
  if (warnedBrokenFm.get(relPath) === mtimeMs) return;
  warnedBrokenFm.set(relPath, mtimeMs);
  logger.warn('scanner', `frontmatter broken in ${relPath} — degraded to no-metadata`);
}

function fmString(fm: Record<string, unknown> | null, key: string): string | null {
  const v = fm?.[key];
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return null;
}

async function readDocMeta(
  projectRoot: string,
  absPath: string,
  type: DocType,
  workspacePath: string,
): Promise<IrisDoc> {
  let text = '';
  let mtimeMs = 0;
  try {
    const [content, stat] = await Promise.all([fs.readFile(absPath, 'utf8'), fs.stat(absPath)]);
    text = content;
    mtimeMs = stat.mtimeMs;
  } catch (err) {
    logger.warn('scanner', `read failed for ${absPath}`, err);
  }
  const html = docFormatOf(absPath) === 'html';
  const { frontmatter, broken } = html
    ? { frontmatter: readHtmlDocMetadata(text), broken: false }
    : parseFrontmatter(text);
  const todos = html ? [] : extractTodos(text);
  const relPath = toRel(projectRoot, absPath);
  if (broken) warnBrokenFrontmatter(relPath, mtimeMs);
  return {
    path: relPath,
    name: basename(absPath),
    type,
    workspacePath,
    title: fmString(frontmatter, 'title'),
    status: fmString(frontmatter, 'status'),
    frontmatter,
    frontmatterBroken: broken,
    todos,
    mtimeMs,
  };
}

/**
 * Recursively collect docs inside a typed folder. Sub-DIRECTORIES inside a
 * typed folder are free-form (tree shape is soft) — UNLESS a subdir is
 * itself a workspace (contains typed folders): that subtree belongs to the
 * nested workspace and is handled by scanWorkspaceDir, not here.
 */
async function collectTypedDocs(
  projectRoot: string,
  typedDirAbs: string,
  type: DocType,
  workspacePath: string,
  nestedWorkspaces: IrisWorkspace[],
): Promise<IrisDoc[]> {
  const docs: IrisDoc[] = [];
  const { dirs, files } = await listDir(typedDirAbs);

  for (const f of files) {
    if (!isIrisDocFileName(f.name)) continue;
    docs.push(await readDocMeta(projectRoot, f.abs, type, workspacePath));
  }

  for (const d of dirs) {
    if (isAssetDir(d.name)) continue;
    if (await isWorkspaceDir(d.abs)) {
      // Nested workspaces retain their own document types in every folder.
      nestedWorkspaces.push(
        await scanWorkspaceDir(projectRoot, d.abs),
      );
    } else if (isDocType(d.name)) {
      // A typed folder nested directly inside another typed folder re-types
      // its subtree (nearest-typed-folder rule).
      docs.push(
        ...(await collectTypedDocs(
          projectRoot,
          d.abs,
          d.name,
          workspacePath,
          nestedWorkspaces,
        )),
      );
    } else {
      // Free-form subdir: same type continues to apply.
      docs.push(
        ...(await collectTypedDocs(
          projectRoot,
          d.abs,
          type,
          workspacePath,
          nestedWorkspaces,
        )),
      );
    }
  }
  return docs;
}

/** A folder is a workspace iff it directly contains at least one typed folder. */
async function isWorkspaceDir(abs: string): Promise<boolean> {
  const { dirs } = await listDir(abs);
  return dirs.some((d) => isDocType(d.name));
}

/**
 * Scan a workspace directory: typed-folder children become this workspace's
 * docs; non-typed dirs are searched for nested workspaces; loose .md files
 * at a workspace root (for example, index.md) are not typed docs and
 * stay out of the lens tree (visible via the raw tree).
 */
async function scanWorkspaceDir(
  projectRoot: string,
  wsAbs: string,
): Promise<IrisWorkspace> {
  const wsRel = toRel(projectRoot, wsAbs);
  const ws: IrisWorkspace = {
    path: wsRel,
    name: basename(wsAbs),
    docs: [],
    external: await externalPathManager.list(projectRoot, wsRel),
    children: [],
  };

  const { dirs } = await listDir(wsAbs);
  for (const d of dirs) {
    if (isAssetDir(d.name)) continue;
    if (isDocType(d.name)) {
      ws.docs.push(
        ...(await collectTypedDocs(
          projectRoot,
          d.abs,
          d.name,
          wsRel,
          ws.children,
        )),
      );
    } else if (await containsWorkspaceSomewhere(d.abs)) {
      // Non-typed folder that (transitively) holds workspaces: descend so
      // arbitrarily organized sub-workspaces are still found.
      ws.children.push(...(await findWorkspaces(projectRoot, d.abs)));
    }
  }

  ws.docs.sort((a, b) => a.path.localeCompare(b.path));
  ws.children.sort((a, b) => a.path.localeCompare(b.path));
  return ws;
}

/** Depth-first: does any descendant folder qualify as a workspace? */
async function containsWorkspaceSomewhere(abs: string): Promise<boolean> {
  if (await isWorkspaceDir(abs)) return true;
  const { dirs } = await listDir(abs);
  for (const d of dirs) {
    if (isAssetDir(d.name)) continue;
    if (await containsWorkspaceSomewhere(d.abs)) return true;
  }
  return false;
}

/** Collect the SHALLOWEST workspaces under a non-typed dir. */
async function findWorkspaces(
  projectRoot: string,
  abs: string,
): Promise<IrisWorkspace[]> {
  if (await isWorkspaceDir(abs)) {
    return [await scanWorkspaceDir(projectRoot, abs)];
  }
  const out: IrisWorkspace[] = [];
  const { dirs } = await listDir(abs);
  for (const d of dirs) {
    if (isAssetDir(d.name)) continue;
    out.push(...(await findWorkspaces(projectRoot, d.abs)));
  }
  return out;
}

/** Scan a project. Cheap full rescan (M1 granularity — .iris trees are small). */
export async function scanProject(projectRoot: string): Promise<IrisScanResult> {
  const projectName = basename(projectRoot);
  const irisAbs = join(projectRoot, IRIS_DIR);

  let hasIris = false;
  try {
    hasIris = (await fs.stat(irisAbs)).isDirectory();
  } catch {
    hasIris = false;
  }

  if (!hasIris) {
    const result = {
      projectRoot,
      projectName,
      hasIris: false,
      root: null,
      scannedAt: Date.now(),
    };
    return result;
  }

  const root = await scanWorkspaceDir(projectRoot, irisAbs);
  root.name = projectName; // root workspace displays the project's name
  const result = { projectRoot, projectName, hasIris: true, root, scannedAt: Date.now() };
  return result;
}

/** Raw file tree of the complete project (escape-hatch view). Dirs first, then files. */
export async function scanRawTree(projectRoot: string): Promise<RawTreeNode | null> {
  try {
    if (!(await fs.stat(projectRoot)).isDirectory()) return null;
  } catch {
    return null;
  }

  async function modifiedTime(abs: string): Promise<number> {
    try {
      return (await fs.stat(abs)).mtimeMs;
    } catch (err) {
      logger.warn('scanner', `stat failed for ${abs}`, err);
      return 0;
    }
  }

  async function walk(abs: string): Promise<RawTreeNode> {
    const { dirs, files } = await listDir(abs);
    const children: RawTreeNode[] = [];
    for (const d of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
      children.push(await walk(d.abs));
    }
    for (const f of files.sort((a, b) => a.name.localeCompare(b.name))) {
      children.push({ name: f.name, path: toRel(projectRoot, f.abs), absolutePath: f.abs, kind: 'file', mtimeMs: await modifiedTime(f.abs) });
    }
    return { name: basename(abs), path: toRel(projectRoot, abs), absolutePath: abs, kind: 'dir', mtimeMs: await modifiedTime(abs), children };
  }

  const root = await walk(projectRoot);
  root.name = basename(projectRoot);
  return root;
}
