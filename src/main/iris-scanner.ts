/**
 * @file src/main/iris-scanner.ts
 * @purpose The protocol's read side — project `.iris/` (layout v2) into the
 *   flat workspace/type/section/doc data model. This is the deterministic
 *   rendering layer's load-bearing wall (software-definition.md §2/§3):
 *
 *     .iris/<workspace>/<type>/<section...>/<doc>
 *
 *   - Position decides meaning; nothing is inferred from folder contents
 *     below the workspace level. `.iris/default/` is the default workspace;
 *     every other direct child of `.iris/` holding a typed folder is a peer.
 *   - Typed folders exist only directly under a workspace root.
 *   - Every directory below a typed folder is a section, whatever its name:
 *     `issue/report/` is the section `report`, never a re-typed subtree.
 *   - The legacy layout (typed folders directly under `.iris/`) is refused
 *     with a LegacyLayout error and no partial projection. See
 *     src/shared/layout.ts for the grammar.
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
  type IrisLayoutError,
  type IrisScanResult,
  type IrisSection,
  type IrisWorkspace,
  type RawTreeNode,
} from '@shared/types';
import {
  classifyLayout,
  DEFAULT_WORKSPACE_NAME,
  IRIS_DIR,
  isDocType,
  LEGACY_LAYOUT_MESSAGE,
  MIXED_LAYOUT_MESSAGE,
  validateWorkspaceName,
  workspaceRootPath,
  type LayoutState,
} from '@shared/layout';
import { logger } from './logger';
import { ExternalPathManager } from './external-path-manager';

const externalPathManager = new ExternalPathManager();

/** Companion asset directories are opaque leaves to the PM projection. */
function isAssetDir(name: string): boolean {
  return name.toLowerCase().endsWith('.assets');
}

/** Hidden directories (staging, tooling) never become sections. */
function isHiddenDir(name: string): boolean {
  return name.startsWith('.');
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
  sectionPath: string,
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
    sectionPath,
    title: fmString(frontmatter, 'title'),
    status: fmString(frontmatter, 'status'),
    frontmatter,
    frontmatterBroken: broken,
    todos,
    mtimeMs,
  };
}

/**
 * Collect docs below a typed folder. Every non-hidden, non-asset
 * subdirectory is a section (recursively); its name never changes the type
 * or the workspace. Section folders are recorded even when empty, so a
 * section created before its first document is still visible.
 */
async function collectTypedDocs(
  projectRoot: string,
  dirAbs: string,
  type: DocType,
  workspacePath: string,
  sectionPath: string,
  sections: IrisSection[],
): Promise<IrisDoc[]> {
  const docs: IrisDoc[] = [];
  const { dirs, files } = await listDir(dirAbs);
  if (sectionPath !== '') sections.push({ type, path: sectionPath });

  for (const f of files) {
    if (!isIrisDocFileName(f.name)) continue;
    docs.push(await readDocMeta(projectRoot, f.abs, type, workspacePath, sectionPath));
  }

  for (const d of dirs) {
    if (isAssetDir(d.name) || isHiddenDir(d.name)) continue;
    const child = sectionPath === '' ? d.name : `${sectionPath}/${d.name}`;
    docs.push(...(await collectTypedDocs(projectRoot, d.abs, type, workspacePath, child, sections)));
  }
  return docs;
}

/** Scan one workspace root: only its direct typed folders hold docs. */
async function scanWorkspaceDir(
  projectRoot: string,
  wsAbs: string,
  typedDirs: readonly { name: DocType; abs: string }[],
  isDefault: boolean,
): Promise<IrisWorkspace> {
  const wsRel = toRel(projectRoot, wsAbs);
  const ws: IrisWorkspace = {
    path: wsRel,
    name: basename(wsAbs),
    isDefault,
    docs: [],
    sections: [],
    external: await externalPathManager.list(projectRoot, wsRel),
  };
  for (const d of typedDirs) {
    ws.docs.push(...(await collectTypedDocs(projectRoot, d.abs, d.name, wsRel, '', ws.sections)));
  }
  ws.docs.sort((a, b) => a.path.localeCompare(b.path));
  ws.sections.sort((a, b) => a.type.localeCompare(b.type) || a.path.localeCompare(b.path));
  return ws;
}

function typedChildren(listing: DirListing): { name: DocType; abs: string }[] {
  return listing.dirs
    .filter((d): d is { name: DocType; abs: string } => isDocType(d.name))
    .sort((a, b) => DOC_TYPES.indexOf(a.name) - DOC_TYPES.indexOf(b.name));
}

function layoutError(state: LayoutState): IrisLayoutError | null {
  if (state === 'legacy') return { code: 'LegacyLayout', message: LEGACY_LAYOUT_MESSAGE };
  if (state === 'mixed') return { code: 'MixedLayout', message: MIXED_LAYOUT_MESSAGE };
  return null;
}

/** Classify `.iris/` by its top level (no writes, no recursion). */
export async function detectLayout(projectRoot: string): Promise<LayoutState> {
  const irisAbs = join(projectRoot, IRIS_DIR);
  let dirs: string[] | null = null;
  try {
    if ((await fs.stat(irisAbs)).isDirectory()) dirs = (await listDir(irisAbs)).dirs.map((d) => d.name);
  } catch {
    dirs = null;
  }
  return classifyLayout({ dirs });
}

/** Scan a project. Cheap full rescan (M1 granularity — .iris trees are small). */
export async function scanProject(projectRoot: string): Promise<IrisScanResult> {
  const projectName = basename(projectRoot);
  const irisAbs = join(projectRoot, IRIS_DIR);
  const base = { projectRoot, projectName, workspaces: [] as IrisWorkspace[], scannedAt: Date.now() };

  let irisListing: DirListing | null = null;
  try {
    if ((await fs.stat(irisAbs)).isDirectory()) irisListing = await listDir(irisAbs);
  } catch {
    irisListing = null;
  }

  const state = classifyLayout({ dirs: irisListing?.dirs.map((d) => d.name) ?? null });
  const error = layoutError(state);
  if (error) return { ...base, hasIris: true, layoutError: error };
  if (state !== 'v2' || !irisListing) return { ...base, hasIris: false, layoutError: null };

  const workspaces: IrisWorkspace[] = [];
  const peers = [...irisListing.dirs].sort((a, b) => a.name.localeCompare(b.name));
  for (const d of peers) {
    const isDefault = d.name === DEFAULT_WORKSPACE_NAME;
    if (!isDefault && validateWorkspaceName(d.name) !== null) continue;
    const listing = await listDir(d.abs);
    const typed = typedChildren(listing);
    // The default workspace is recognized by name; a peer needs a typed folder.
    if (!isDefault && typed.length === 0) continue;
    const ws = await scanWorkspaceDir(projectRoot, d.abs, typed, isDefault);
    if (isDefault) {
      ws.name = projectName; // the default workspace displays the project's name
      ws.path = workspaceRootPath(DEFAULT_WORKSPACE_NAME);
      workspaces.unshift(ws);
    } else {
      workspaces.push(ws);
    }
  }
  return { ...base, hasIris: true, workspaces, layoutError: null };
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
