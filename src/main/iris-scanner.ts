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
 *   - Invalid root structures are refused with an InvalidLayout error
 *     and no partial projection. See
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
  type IrisScanCompleteness,
  type IrisScanIssue,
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
  INVALID_LAYOUT_MESSAGE,
  validateWorkspaceName,
  workspaceRootPath,
  type LayoutState,
} from '@shared/layout';
import { parseSectionOrder, sectionRanks, SECTION_ORDER_FILE } from '@shared/section-order';
import { logger } from './logger';
import { ExternalPathManager } from './external-path-manager';
import { readDocumentText } from './document-read';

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

/**
 * Per-scan bookkeeping. `issues` records every read that failed for a reason
 * other than "it does not exist": such a scan is incomplete, and the renderer
 * must not mistake a missing directory listing for an empty directory.
 */
interface ScanContext {
  projectRoot: string;
  seen: Set<string>;
  issues: IrisScanIssue[];
  trustCache: boolean;
  cache: Map<string, CacheEntry>;
  warnings: Map<string, number>;
  read<T>(operation: () => Promise<T>): Promise<T>;
  startedAt: number;
}

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'UNKNOWN';
}

/** The path really is gone (or never was a directory): not a scan failure. */
function isAbsent(err: unknown): boolean {
  const code = errorCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Errors worth an immediate second attempt (Windows sharing, fd pressure). */
const TRANSIENT_CODES = new Set(['EBUSY', 'EMFILE', 'ENFILE', 'EAGAIN', 'EPERM']);
const TRANSIENT_RETRIES = 2;
const TRANSIENT_DELAY_MS = 50;

async function withTransientRetry<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read();
    } catch (err) {
      if (attempt >= TRANSIENT_RETRIES || !TRANSIENT_CODES.has(errorCode(err))) throw err;
      await new Promise((resolve) => setTimeout(resolve, TRANSIENT_DELAY_MS * (attempt + 1)));
    }
  }
}

function recordIssue(ctx: ScanContext | undefined, abs: string, err: unknown): void {
  if (!ctx) return;
  const path = abs === ctx.projectRoot ? '' : toRel(ctx.projectRoot, abs);
  ctx.issues.push({ path, code: errorCode(err) });
}

/** A small text file's body, or '' when it cannot be read. */
async function readText(abs: string, ctx?: ScanContext): Promise<string> {
  try {
    return await withTransientRetry(() => readDocumentText(abs));
  } catch (err) {
    if (isAbsent(err)) return '';
    logger.warn('scanner', `read failed for ${abs}`, err);
    recordIssue(ctx, abs, err);
    return '';
  }
}

/**
 * List one directory. A directory that does not exist lists as empty; any
 * other failure also lists as empty but is recorded on `ctx`, so the scan
 * result says which subtree it could not see.
 */
async function listDir(abs: string, ctx?: ScanContext): Promise<DirListing> {
  const out: DirListing = { dirs: [], files: [] };
  let entries;
  try {
    entries = await withTransientRetry(() => fs.readdir(abs, { withFileTypes: true }));
  } catch (err) {
    if (isAbsent(err)) return out;
    logger.warn('scanner', `readdir failed for ${abs}`, err);
    recordIssue(ctx, abs, err);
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
const warnedBrokenFm = new Map<string, Map<string, number>>();

function warnBrokenFrontmatter(ctx: ScanContext, absPath: string, relPath: string, mtimeMs: number): void {
  if (ctx.warnings.get(absPath) === mtimeMs) return;
  ctx.warnings.set(absPath, mtimeMs);
  logger.warn('scanner', `frontmatter broken in ${relPath} — degraded to no-metadata`);
}

function fmString(fm: Record<string, unknown> | null, key: string): string | null {
  const v = fm?.[key];
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return null;
}

/** What a document's content contributes to its scan entry. */
interface ParsedDocContent {
  frontmatter: Record<string, unknown> | null;
  broken: boolean;
  todos: IrisDoc['todos'];
}

interface CacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  parsed: ParsedDocContent;
}

/**
 * Parsed content, partitioned by project root and keyed by absolute path.
 * A rescan then only stats unchanged documents instead of re-reading them.
 *
 * Metadata can never *prove* content is unchanged, so an entry is only
 * reused when all of these hold (issue 2026-12-02 新建文档扫描不到的潜在问题):
 *
 * 1. mtime, ctime, size and inode all match. ctime cannot be set back by
 *    `utimes`, and a delete + recreate changes the inode where the platform
 *    reports one (0 means "not reported" and is ignored).
 * 2. The caller trusts the cache — ProjectManager passes `trustCache` only
 *    while its watcher has been healthy since `ready`, and invalidates the
 *    entry of every path the watcher reports (see `invalidateScanCache`).
 * 3. The file was not modified within RACY_WINDOW_MS of the read (git's
 *    "racy timestamp" rule): such a file may still be changing without its
 *    metadata moving, so its parse is not stored.
 *
 * Entries for files a complete scan no longer sees are pruned; a project's
 * partition is dropped when the project closes.
 */
const cacheByProject = new Map<string, Map<string, CacheEntry>>();
const RACY_WINDOW_MS = 2_000;

function projectCache(projectRoot: string): Map<string, CacheEntry> {
  let cache = cacheByProject.get(projectRoot);
  if (!cache) {
    cache = new Map();
    cacheByProject.set(projectRoot, cache);
  }
  return cache;
}

/** Forget cached parses: one project's, or (no argument) every project's. */
export function clearScanCache(projectRoot?: string): void {
  if (projectRoot === undefined) {
    cacheByProject.clear();
    warnedBrokenFm.clear();
  } else {
    cacheByProject.delete(projectRoot);
    warnedBrokenFm.delete(projectRoot);
  }
}

/**
 * Forget the cached parse of one path, and of everything below it (a
 * removed or renamed directory). Called for every watcher event.
 */
export function invalidateScanCache(projectRoot: string, absPath: string): void {
  const cache = cacheByProject.get(projectRoot);
  if (!cache) return;
  cache.delete(absPath);
  const prefix = absPath + sep;
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

/** Test/diagnostic hook: number of cached parses for a project. */
export function scanCacheSize(projectRoot: string): number {
  return cacheByProject.get(projectRoot)?.size ?? 0;
}

function inodeOf(stat: { ino: number }): number {
  return Number.isFinite(stat.ino) ? stat.ino : 0;
}

function cacheMatches(entry: CacheEntry, stat: { mtimeMs: number; ctimeMs: number; size: number; ino: number }): boolean {
  if (entry.mtimeMs !== stat.mtimeMs || entry.ctimeMs !== stat.ctimeMs || entry.size !== stat.size) {
    return false;
  }
  const ino = inodeOf(stat);
  return entry.ino === 0 || ino === 0 || entry.ino === ino;
}

function parseDocContent(absPath: string, text: string): ParsedDocContent {
  const html = docFormatOf(absPath) === 'html';
  const { frontmatter, broken } = html
    ? { frontmatter: readHtmlDocMetadata(text), broken: false }
    : parseFrontmatter(text);
  return { frontmatter, broken, todos: html ? [] : extractTodos(text) };
}

async function readDocMeta(
  ctx: ScanContext,
  absPath: string,
  type: DocType,
  workspacePath: string,
  sectionPath: string,
): Promise<IrisDoc> {
  return ctx.read(() => readDocMetaWithinSlot(ctx, absPath, type, workspacePath, sectionPath));
}

async function readDocMetaWithinSlot(
  ctx: ScanContext, absPath: string, type: DocType, workspacePath: string, sectionPath: string,
): Promise<IrisDoc> {
  const projectRoot = ctx.projectRoot;
  const cache = ctx.cache;
  let mtimeMs = 0;
  let parsed: ParsedDocContent | null = null;
  ctx.seen.add(absPath);
  try {
    const stat = await withTransientRetry(() => fs.stat(absPath));
    mtimeMs = stat.mtimeMs;
    const cached = ctx.trustCache ? cache.get(absPath) : undefined;
    if (cached && cacheMatches(cached, stat)) {
      parsed = cached.parsed;
    } else {
      parsed = parseDocContent(absPath, await withTransientRetry(() => readDocumentText(absPath)));
      // A file touched within the racy window may still change without its
      // metadata moving: use this parse, but never let a later scan reuse it.
      if (ctx.startedAt - stat.mtimeMs >= RACY_WINDOW_MS) {
        cache.set(absPath, {
          mtimeMs: stat.mtimeMs,
          ctimeMs: stat.ctimeMs,
          size: stat.size,
          ino: inodeOf(stat),
          parsed,
        });
      } else {
        cache.delete(absPath);
      }
    }
  } catch (err) {
    cache.delete(absPath);
    // Vanished between listing and reading: the next scan drops it.
    if (!isAbsent(err)) {
      logger.warn('scanner', `read failed for ${absPath}`, err);
      recordIssue(ctx, absPath, err);
    }
  }
  const { frontmatter, broken, todos } = parsed ?? parseDocContent(absPath, '');
  const relPath = toRel(projectRoot, absPath);
  if (broken) warnBrokenFrontmatter(ctx, absPath, relPath, mtimeMs);
  else ctx.warnings.delete(absPath);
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
  ctx: ScanContext,
  dirAbs: string,
  type: DocType,
  workspacePath: string,
  sectionPath: string,
  sections: IrisSection[],
  rank: number | null = null,
): Promise<IrisDoc[]> {
  const { dirs, files } = await listDir(dirAbs, ctx);
  if (sectionPath !== '') sections.push({ type, path: sectionPath, rank });
  const orderFile = files.find((f) => f.name === SECTION_ORDER_FILE);
  const ranks = orderFile ? sectionRanks(parseSectionOrder(await readText(orderFile.abs, ctx))) : null;

  // Siblings are independent: read them concurrently. Callers sort the
  // result, so completion order never shows.
  const [own, nested] = await Promise.all([
    Promise.all(
      files
        .filter((f) => isIrisDocFileName(f.name))
        .map((f) => readDocMeta(ctx, f.abs, type, workspacePath, sectionPath)),
    ),
    Promise.all(
      dirs
        .filter((d) => !isAssetDir(d.name) && !isHiddenDir(d.name))
        .map((d) => {
          const child = sectionPath === '' ? d.name : `${sectionPath}/${d.name}`;
          const childRank = ranks?.get(d.name) ?? null;
          return collectTypedDocs(ctx, d.abs, type, workspacePath, child, sections, childRank);
        }),
    ),
  ]);
  return [...own, ...nested.flat()];
}

/** Scan one workspace root: only its direct typed folders hold docs. */
async function scanWorkspaceDir(
  ctx: ScanContext,
  wsAbs: string,
  typedDirs: readonly { name: DocType; abs: string }[],
  isDefault: boolean,
): Promise<IrisWorkspace> {
  const projectRoot = ctx.projectRoot;
  const wsRel = toRel(projectRoot, wsAbs);
  const ws: IrisWorkspace = {
    path: wsRel,
    name: basename(wsAbs),
    isDefault,
    docs: [],
    sections: [],
    external: await externalPathManager.list(projectRoot, wsRel),
  };
  const perType = await Promise.all(
    typedDirs.map((d) => collectTypedDocs(ctx, d.abs, d.name, wsRel, '', ws.sections)),
  );
  ws.docs.push(...perType.flat());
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
  if (state === 'invalid') return { code: 'InvalidLayout', message: INVALID_LAYOUT_MESSAGE };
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

export interface ScanOptions {
  /**
   * Reuse cached parses whose metadata is unchanged. Off by default: only a
   * caller that knows every change since the parse was invalidated (a
   * healthy watcher) may turn it on. A scan without it still refreshes the
   * cache for later trusted scans.
   */
  trustCache?: boolean;
}

/**
 * Scan a project. Cheap full rescan (M1 granularity — .iris trees are small).
 * Directory membership is always read fresh; only parsed file content is
 * cached (see `cacheByProject`). Failures other than "does not exist" never
 * reject the scan: they are reported in `completeness`.
 */
/**
 * Process-wide snapshot counter. Each scan takes the next value when it
 * STARTS, so a higher `snapshotSeq` always reflects disk state at least as
 * new as a lower one — whichever entry point (open, restore, rescan) asked.
 * The renderer commits a snapshot only if it is newer than the one shown.
 */
let lastSnapshotSeq = 0;

/** Bound file buffers and parsers across all workspaces in one scan. */
function documentReadQueue(): ScanContext['read'] {
  const slots = Array.from({ length: 4 }, () => Promise.resolve());
  let nextSlot = 0;
  return <T>(operation: () => Promise<T>): Promise<T> => {
    const index = nextSlot++ % slots.length;
    const result = slots[index]!.then(operation);
    slots[index] = result.then(() => undefined, () => undefined);
    return result;
  };
}

export async function scanProject(projectRoot: string, options: ScanOptions = {}): Promise<IrisScanResult> {
  const snapshotSeq = ++lastSnapshotSeq;
  const projectName = basename(projectRoot);
  const irisAbs = join(projectRoot, IRIS_DIR);
  let warnings = warnedBrokenFm.get(projectRoot);
  if (!warnings) {
    warnings = new Map();
    warnedBrokenFm.set(projectRoot, warnings);
  }
  const ctx: ScanContext = {
    projectRoot,
    seen: new Set(),
    issues: [],
    trustCache: options.trustCache === true,
    cache: projectCache(projectRoot),
    warnings,
    read: documentReadQueue(),
    startedAt: Date.now(),
  };
  const base = {
    projectRoot,
    projectName,
    workspaces: [] as IrisWorkspace[],
    scannedAt: ctx.startedAt,
    snapshotSeq,
  };
  const completeness = (): IrisScanCompleteness => ({
    complete: ctx.issues.length === 0,
    issues: [...ctx.issues].sort((a, b) => a.path.localeCompare(b.path)),
  });

  let irisListing: DirListing | null = null;
  try {
    const stat = await withTransientRetry(() => fs.stat(irisAbs));
    if (stat.isDirectory()) {
      const issuesBefore = ctx.issues.length;
      irisListing = await listDir(irisAbs, ctx);
      // Without the top-level listing there is no layout to classify: report
      // the failure instead of projecting an uninitialized project.
      if (ctx.issues.length > issuesBefore) {
        return { ...base, hasIris: true, layoutError: null, completeness: completeness() };
      }
    }
  } catch (err) {
    if (!isAbsent(err)) {
      logger.warn('scanner', `stat failed for ${irisAbs}`, err);
      recordIssue(ctx, irisAbs, err);
      return { ...base, hasIris: true, layoutError: null, completeness: completeness() };
    }
    irisListing = null;
  }

  const state = classifyLayout({ dirs: irisListing?.dirs.map((d) => d.name) ?? null });
  const error = layoutError(state);
  if (error) return { ...base, hasIris: true, layoutError: error, completeness: completeness() };
  if (state !== 'v2' || !irisListing) {
    ctx.cache.clear();
    ctx.warnings.clear();
    return { ...base, hasIris: false, layoutError: null, completeness: completeness() };
  }

  const workspaces: IrisWorkspace[] = [];
  const peers = [...irisListing.dirs].sort((a, b) => a.name.localeCompare(b.name));
  const scanned = await Promise.all(
    peers.map(async (d) => {
      const isDefault = d.name === DEFAULT_WORKSPACE_NAME;
      if (!isDefault && validateWorkspaceName(d.name) !== null) return null;
      // One workspace failing (e.g. it vanishes between the listing and its
      // external-path check) must not take the healthy ones down with it.
      try {
        const typed = typedChildren(await listDir(d.abs, ctx));
        // The default workspace is recognized by name; a peer needs a typed folder.
        if (!isDefault && typed.length === 0) return null;
        const ws = await scanWorkspaceDir(ctx, d.abs, typed, isDefault);
        if (isDefault) {
          ws.name = projectName; // the default workspace displays the project's name
          ws.path = workspaceRootPath(DEFAULT_WORKSPACE_NAME);
        }
        return ws;
      } catch (err) {
        logger.warn('scanner', `workspace scan failed for ${d.abs}`, err);
        recordIssue(ctx, d.abs, err);
        return null;
      }
    }),
  );
  for (const ws of scanned) {
    if (!ws) continue;
    if (ws.isDefault) workspaces.unshift(ws);
    else workspaces.push(ws);
  }
  // Drop cached parses of documents that no longer exist. An incomplete scan
  // did not see everything, so it prunes nothing.
  if (ctx.issues.length === 0) {
    for (const key of ctx.cache.keys()) {
      if (!ctx.seen.has(key)) ctx.cache.delete(key);
    }
    for (const key of ctx.warnings.keys()) {
      if (!ctx.seen.has(key)) ctx.warnings.delete(key);
    }
  }
  return { ...base, hasIris: true, workspaces, layoutError: null, completeness: completeness() };
}

/** Raw file tree of the complete project (escape-hatch view). Dirs first, then files. */
export const MAX_RAW_TREE_ENTRIES = 100_000;
export const MAX_RAW_TREE_DEPTH = 128;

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

  let entriesRead = 1;
  const tooLarge = (): Error => Object.assign(new Error(
    `Raw project tree exceeds the ${MAX_RAW_TREE_ENTRIES}-entry or ${MAX_RAW_TREE_DEPTH}-level limit`,
  ), { code: 'TreeTooLarge' });
  async function listRawDirectory(abs: string): Promise<DirListing> {
    const listing: DirListing = { dirs: [], files: [] };
    try {
      // Stream directory entries so one enormous folder cannot exhaust memory
      // in readdir before we get a chance to enforce the tree budget.
      const directory = await fs.opendir(abs);
      for await (const entry of directory) {
        if (++entriesRead > MAX_RAW_TREE_ENTRIES) throw tooLarge();
        const child = { name: entry.name, abs: join(abs, entry.name) };
        if (entry.isDirectory()) listing.dirs.push(child);
        else if (entry.isFile()) listing.files.push(child);
      }
    } catch (error) {
      if (errorCode(error) === 'TreeTooLarge') throw error;
      logger.warn('scanner', `readdir failed for ${abs}`, error);
    }
    return listing;
  }
  async function walk(abs: string, depth = 0): Promise<RawTreeNode> {
    if (depth > MAX_RAW_TREE_DEPTH) throw tooLarge();
    const { dirs, files } = await listRawDirectory(abs);
    const children: RawTreeNode[] = [];
    for (const d of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
      children.push(await walk(d.abs, depth + 1));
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
