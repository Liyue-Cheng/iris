/**
 * @file src/main/project-manager.ts
 * @purpose Current-project lifecycle: open/close, chokidar watch over .iris/,
 *   debounced change batching, and the read queries (scan / raw tree /
 *   doc read) scoped to the open project.
 *
 * v1 manages exactly one project at a time (software-definition.md §7).
 * Opening a new project tears down the previous watcher.
 *
 * Watching follows the contract "files are the contract": Iris never parses
 * agent output — every change, whether from the editor, an agent session or
 * an external tool, arrives here as a file event and flows to the renderer
 * as evt:fs:iris-changed, where an ISR re-projects.
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join, normalize, resolve, sep } from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type {
  AssetImportPayload,
  AssetImportResult,
  AssetInventory,
  AssociatedPathEntry,
  ContextPreview,
  ExternalChildIdentity,
  ExternalDirListing,
  ExternalMoveRequest,
  ExternalPathEntry,
  ExternalPathIdentity,
  WorkspaceExternalPaths,
  DocContent,
  DocImageResult,
  DocMoveResult,
  DocType,
  FsIrisChangedEvent,
  IrisScanResult,
  ProjectInitResult,
  ProjectPromptEntryStatus,
  ProjectPromptConflict,
  ProjectToolbarAction,
  RawTreeNode,
  SoftwareEntryStatus,
  SoftwarePromptState,
} from '@shared/types';
import { DOC_TYPES } from '@shared/types';
import {
  DEFAULT_WORKSPACE_PATH,
  IRIS_DIR,
  isDocType,
  isInsideIris,
  isValidWorkspacePath,
  normalizeSectionPath,
  parentSectionPath,
  parseDocPath,
  PROJECT_SETTINGS_PATH,
  rebaseMarkdownLinks,
  sectionDirPath,
  validateWorkspaceName,
  workspaceRootPath,
} from '@shared/layout';
import { slugify, splitFrontmatter } from '@shared/markdown-utils';
import {
  docFormatOf,
  htmlDocSkeleton,
  isIrisDocFileName,
  readHtmlDocMetadata,
  type DocFormat,
} from '@shared/html-doc';
import { REPORT_STATUS } from '@shared/document-status';
import { detectLayout, parseFrontmatter, scanProject, scanRawTree } from './iris-scanner';
import { FOREIGN_AGENT_ENTRIES } from './iris-templates';
import {
  assembleContextPreview,
  removePromptEntryBlocks,
  syncEntryFile,
  syncPromptEntryFile,
} from './agent-injection';
import {
  classifySoftwareBlock,
  buildSoftwareBlock,
  docSkeleton,
  normalizePromptBody,
  parseProjectBlocks,
} from './software-prompt';
import { logger } from './logger';
import { AssetManager } from './asset-manager';
import { EXTERNAL_PATHS_FILE, ExternalPathManager } from './external-path-manager';
import { mainT } from './i18n';
import { writeFileAtomic } from './atomic-write';
import {
  ensureProjectLayoutVersion,
  MISSING_PROJECT_SETTINGS_REVISION,
  readProjectSettings,
  initializeProjectSettingsFile,
  SUPPORTED_PROJECT_ENTRY_PATHS,
  updateProjectEntries,
  updateProjectPrompt,
  updateProjectToolbar,
  type ProjectSettingsFileSnapshot,
} from './project-settings';
import {
  AppError,
  type AppErrorDomain,
} from '@shared/app-error';

/** Entry files Iris may write the `<iris-software>` block into. */
const WRITABLE_ENTRIES: readonly string[] = SUPPORTED_PROJECT_ENTRY_PATHS;

const DEBOUNCE_MS = 150;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_MIME = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
]);

export class ProjectError<TDetails = unknown> extends AppError<TDetails> {
  constructor(
    public readonly code:
      | 'NotADirectory'
      | 'NoProject'
      | 'OutsideProject'
      | 'ReadFailed'
      | 'WriteConflict'
      | 'WriteFailed'
      | 'InvalidPayload'
      | 'LegacyLayout',
    message: string,
    options: {
      domain?: AppErrorDomain;
      details?: TDetails;
      retryable?: boolean;
    } = {},
  ) {
    super(options.domain ?? 'project', code, `[ProjectManager] ${code}: ${message}`, options);
    this.name = 'ProjectError';
  }
}

export interface PreparedProject {
  root: string;
  scan: IrisScanResult;
}

export class ProjectManager extends EventEmitter {
  private readonly assetManager = new AssetManager();
  private readonly externalPathManager = new ExternalPathManager();
  private projectRoot: string | null = null;
  private watcher: FSWatcher | null = null;
  private pendingChanges: FsIrisChangedEvent['changes'] = [];
  private pendingPromptChanges: FsIrisChangedEvent['changes'] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private watcherRetryTimer: NodeJS.Timeout | null = null;
  private watcherRetryAttempt = 0;
  private watcherGeneration = 0;
  private promptReconcileTail: Promise<void> = Promise.resolve();
  private projectPromptConflicts: ProjectPromptConflict[] = [];
  private readonly projectPromptWriteErrors = new Map<string, string>();
  private projectSettingsError: string | null = null;

  /** Absolute root of the currently open project (null when none). */
  getRoot(): string | null {
    return this.projectRoot;
  }

  /**
   * Validate and scan a target without disturbing the currently open project.
   * Project switching uses this as its reversible preparation phase.
   */
  async prepareOpen(root: string): Promise<PreparedProject> {
    const abs = normalize(resolve(root));
    let canonicalRoot: string;
    let stat;
    try {
      canonicalRoot = normalize(await fs.realpath(abs));
      stat = await fs.stat(canonicalRoot);
    } catch {
      throw new ProjectError('NotADirectory', mainT('error.projectCannotAccess', { path: abs }));
    }
    if (!stat.isDirectory()) {
      throw new ProjectError('NotADirectory', mainT('error.projectNotDirectory', { path: canonicalRoot }));
    }

    return { root: canonicalRoot, scan: await scanProject(canonicalRoot) };
  }

  /** Commit a prepared project and replace the current watcher. */
  async activatePrepared(prepared: PreparedProject): Promise<IrisScanResult> {
    await this.close();
    this.projectRoot = prepared.root;

    // Project switch becomes irreversible before activation: old PTYs have
    // already been drained. Prompt mirroring and watcher setup are auxiliary
    // services, so failures here degrade the opened project instead of
    // stranding main on B while renderer rolls back to A.
    try {
      // A legacy/mixed layout is refused read-only: no settings, prompt or
      // entry-file writes until the user migrates it by hand.
      if (prepared.scan.hasIris && !prepared.scan.layoutError) {
        await this.initializeProjectSettings(prepared.root);
      }
      this.emit('healthChanged', { domain: 'prompt-projection', state: 'healthy' });
    } catch (err) {
      logger.warn('project', `initial project prompt reconciliation failed for ${prepared.root}`, err);
      this.emit('healthChanged', { domain: 'prompt-projection', state: 'degraded', error: err });
    }

    // Watch even when .iris/ doesn't exist yet: its later creation (manual
    // mkdir or the M5 init wizard) must light the tree up without a restart.
    try {
      this.watcherGeneration += 1;
      this.startWatcher(prepared.root, this.watcherGeneration);
    } catch (err) {
      logger.warn('project', `watcher setup failed for ${prepared.root}`, err);
      this.emit('healthChanged', { domain: 'project-watcher', state: 'degraded', error: err });
    }
    logger.info('project', `opened ${prepared.root} (hasIris=${prepared.scan.hasIris})`);
    return prepared.scan;
  }

  /** Back-compatible one-shot open used by non-transactional callers/tests. */
  async open(root: string): Promise<IrisScanResult> {
    return this.activatePrepared(await this.prepareOpen(root));
  }

  async close(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.watcherRetryTimer) clearTimeout(this.watcherRetryTimer);
    this.watcherRetryTimer = null;
    this.watcherRetryAttempt = 0;
    this.watcherGeneration += 1;
    this.pendingChanges = [];
    this.pendingPromptChanges = [];
    if (this.watcher) {
      await this.watcher.close().catch(() => {});
      this.watcher = null;
    }
    this.projectRoot = null;
    this.projectPromptConflicts = [];
    this.projectPromptWriteErrors.clear();
    this.projectSettingsError = null;
  }

  /** Rescan the open project (projection query). */
  async scan(): Promise<IrisScanResult> {
    const root = this.requireRoot();
    return scanProject(root);
  }

  async rawTree(): Promise<RawTreeNode | null> {
    const root = this.requireRoot();
    return scanRawTree(root);
  }

  /** Read one doc (projection query). Path must stay inside the project. */
  async readDoc(relPath: string): Promise<DocContent> {
    const root = this.requireRoot();
    const abs = this.resolveInside(root, relPath);
    let raw: string;
    try {
      const real = await fs.realpath(abs);
      this.resolveInside(root, real);
      raw = await fs.readFile(abs, 'utf8');
    } catch (err) {
      throw new ProjectError(
        'ReadFailed',
        mainT('error.projectReadFailed', {
          path: relPath,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    if (docFormatOf(relPath) === 'html') {
      // HTML metadata lives in the head; the whole page is the body.
      return { path: relPath, raw, body: raw, frontmatter: readHtmlDocMetadata(raw), frontmatterBroken: false };
    }
    const { frontmatter, broken } = parseFrontmatter(raw);
    const body = broken || frontmatter !== null ? stripFrontmatter(raw) : raw;
    return { path: relPath, raw, body, frontmatter, frontmatterBroken: broken };
  }

  /** Resolve a Markdown image relative to its document without exposing a
   *  file:// URL. SVG is intentionally excluded because active SVG content is
   *  a much broader security surface than the raster formats Iris needs. */
  async readDocImage(docPath: string, source: string): Promise<DocImageResult> {
    const root = this.requireRoot();
    if (!source || /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(source)) {
      return { dataUrl: null, error: 'invalid-path' };
    }

    let cleanSource: string;
    try {
      cleanSource = decodeURIComponent(source.split(/[?#]/, 1)[0] ?? '');
    } catch {
      return { dataUrl: null, error: 'invalid-path' };
    }

    const relPath = join(dirname(docPath), cleanSource);
    let abs: string;
    try {
      abs = this.resolveInside(root, relPath);
    } catch {
      return { dataUrl: null, error: 'invalid-path' };
    }
    const extension = abs.slice(abs.lastIndexOf('.')).toLowerCase();
    const mime = IMAGE_MIME.get(extension);
    if (!mime) return { dataUrl: null, error: 'unsupported-type' };

    try {
      const stat = await fs.lstat(abs);
      if (!stat.isFile() || stat.isSymbolicLink()) return { dataUrl: null, error: 'read-failed' };
      this.resolveInside(root, await fs.realpath(abs));
      if (stat.size > MAX_IMAGE_BYTES) return { dataUrl: null, error: 'too-large' };
      const bytes = await fs.readFile(abs);
      return { dataUrl: `data:${mime};base64,${bytes.toString('base64')}`, error: null };
    } catch {
      return { dataUrl: null, error: 'read-failed' };
    }
  }

  /** Read the active project's App settings. Missing files project as defaults. */
  projectSettings(): Promise<ProjectSettingsFileSnapshot> {
    return readProjectSettings(this.requireRoot());
  }

  /** Replace only toolbar.actions, preserving future/unknown project settings. */
  updateProjectToolbar(
    actions: readonly ProjectToolbarAction[],
    expectedRevision: string,
  ): Promise<ProjectSettingsFileSnapshot> {
    if (this.projectPromptConflicts.length > 0) {
      throw new ProjectError('WriteConflict', 'Resolve the project prompt migration conflict first');
    }
    return updateProjectToolbar(this.requireRoot(), actions, expectedRevision);
  }

  async listAssets(docPath: string): Promise<AssetInventory> {
    return this.assetManager.list(this.requireRoot(), docPath);
  }

  async importAsset(payload: AssetImportPayload): Promise<AssetImportResult> {
    return this.assetManager.import(this.requireRoot(), payload);
  }

  async addAssociatedPath(docPath: string, targetPath: string): Promise<AssociatedPathEntry> {
    return this.assetManager.addAssociated(this.requireRoot(), docPath, targetPath);
  }

  async removeAssociatedPath(docPath: string, targetPath: string): Promise<void> {
    return this.assetManager.removeAssociated(this.requireRoot(), docPath, targetPath);
  }

  async resolveAssociatedPath(docPath: string, targetPath: string): Promise<string> {
    return this.assetManager.resolveAssociated(this.requireRoot(), docPath, targetPath);
  }

  listExternalPaths(workspacePath: string): Promise<WorkspaceExternalPaths> {
    return this.externalPathManager.list(this.requireRoot(), workspacePath);
  }

  addExternalPath(workspacePath: string, targetPath: string): Promise<ExternalPathEntry> {
    return this.externalPathManager.add(this.requireRoot(), workspacePath, targetPath);
  }

  removeExternalPath(identity: ExternalPathIdentity): Promise<void> {
    return this.externalPathManager.remove(this.requireRoot(), identity);
  }

  resolveExternalPath(identity: ExternalPathIdentity): Promise<ExternalPathEntry> {
    return this.externalPathManager.resolve(this.requireRoot(), identity);
  }

  moveExternalPath(request: ExternalMoveRequest): Promise<void> {
    return this.externalPathManager.move(this.requireRoot(), request);
  }

  resolveExternalChild(identity: ExternalChildIdentity): ReturnType<ExternalPathManager['resolveChild']> {
    return this.externalPathManager.resolveChild(this.requireRoot(), identity);
  }

  listExternalDir(identity: ExternalChildIdentity): Promise<ExternalDirListing> {
    return this.externalPathManager.listDir(this.requireRoot(), identity);
  }

  /** Compare-and-swap a document. expectedContent is the renderer's baseline;
   * null is the explicit user-authorized overwrite path. Identical content is
   * a no-op so false dirty state can never perturb mtime ordering. */
  async writeDoc(
    relPath: string,
    content: string,
    expectedContent: string | null,
  ): Promise<{ path: string }> {
    const root = this.requireRoot();
    if (typeof content !== 'string' || (expectedContent !== null && typeof expectedContent !== 'string')) {
      throw new ProjectError('InvalidPayload', mainT('error.projectWritePayload'));
    }
    const abs = this.resolveInside(root, relPath);
    let current: string;
    try {
      current = await fs.readFile(abs, 'utf8');
    } catch (err) {
      throw new ProjectError(
        'WriteConflict',
        mainT('error.projectCompareFailed', {
          path: relPath,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    if (current === content) return { path: relPath };
    if (expectedContent !== null && current !== expectedContent) {
      throw new ProjectError('WriteConflict', mainT('error.projectChanged', { path: relPath }));
    }

    try {
      await writeFileAtomic(abs, content);
    } catch (err) {
      throw new ProjectError(
        'WriteFailed',
        mainT('error.projectWriteFailed', {
          path: relPath,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return { path: relPath };
  }

  /**
   * Create a doc in a typed folder (doc.create instruction body).
   * issue/report names get the protocol's date prefix (concurrent creation
   * by multiple humans/agents must not collide); collisions append -2, -3…
   * HTML documents may live in any typed folder, but Iris only CREATES them
   * in report/ — issues and status docs stay Markdown (append history, task
   * checkboxes).
   */
  async createDoc(payload: {
    workspacePath: string;
    type: DocType;
    title: string;
    format?: DocFormat;
    /** Optional section below the type folder ('a' or 'a/b'); '' = type root. */
    sectionPath?: string;
  }): Promise<{ path: string }> {
    const root = this.requireRoot();
    const { workspacePath, type, title } = payload;
    const format = payload.format ?? 'markdown';
    const sectionPath =
      payload.sectionPath === undefined
        ? ''
        : typeof payload.sectionPath === 'string'
          ? normalizeSectionPath(payload.sectionPath)
          : null;
    if (
      typeof workspacePath !== 'string' || !isValidWorkspacePath(workspacePath) ||
      typeof type !== 'string' || !isDocType(type) || typeof title !== 'string' ||
      sectionPath === null ||
      (format !== 'markdown' && format !== 'html') ||
      (format === 'html' && type !== 'report')
    ) {
      throw new ProjectError('InvalidPayload', mainT('error.projectCreatePayload'));
    }
    await this.requireV2Layout(root);
    const extension = format === 'html' ? '.html' : '.md';
    const slug = slugify(title);
    const today = new Date();
    const datePrefix = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}-`;
    const baseName = (type === 'issue' || type === 'report' ? datePrefix : '') + slug;

    const dirRel = sectionDirPath(workspacePath, type, sectionPath);
    const dirAbs = this.resolveInside(root, dirRel);
    await fs.mkdir(dirAbs, { recursive: true });

    // A sibling of either format claims the shared `<name>.assets/` directory.
    const taken = async (name: string): Promise<boolean> =>
      (await Promise.all(['.md', '.html', '.htm'].map((ext) => exists(join(dirAbs, name + ext)))))
        .some(Boolean);
    let stem = baseName;
    for (let n = 2; await taken(stem); n++) stem = `${baseName}-${n}`;
    const fileName = stem + extension;

    // Markdown: no body H1 — the typed header owns the title (frontmatter 不进
    // 正文编辑器); a scaffolded heading would render the title twice. HTML is a
    // standalone page, so its skeleton carries its own visible heading.
    const content = format === 'html' ? htmlDocSkeleton(title, REPORT_STATUS.active) : docSkeleton(type, title);

    const relPath = `${dirRel}/${fileName}`;
    const abs = this.resolveInside(root, relPath);
    try {
      // wx: fail rather than overwrite if a race sneaks in after the probe
      await fs.writeFile(abs, content, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      throw new ProjectError(
        'WriteFailed',
        mainT('error.projectCreateFailed', {
          path: relPath,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return { path: relPath };
  }

  /**
   * Delete a doc (doc.delete instruction body — a HUMAN UI gesture; the
   * software prompt's "do not delete issues" binds agent write-back, not the
   * user). Scoped to Iris document files (.md/.html) under .iris/ — the only
   * files Iris owns.
   */
  async deleteDoc(
    relPath: string,
    trashItem: (absolutePath: string) => Promise<void> = (path) =>
      fs.rm(path, { recursive: true }),
  ): Promise<{ path: string; assetCount: number }> {
    const root = this.requireRoot();
    if (!isIrisDocFileName(relPath) || !isInsideIris(relPath)) {
      throw new ProjectError('InvalidPayload', mainT('error.projectDeleteRefused', { path: relPath }));
    }
    const abs = this.resolveInside(root, relPath);
    const companionRel = this.assetManager.companionPath(relPath);
    const companionAbs = this.resolveInside(root, companionRel);
    const assetCount = await this.assetManager.managedFileCount(root, relPath);
    const companionStat = await fs.lstat(companionAbs).catch(() => null);
    if (companionStat && (!companionStat.isDirectory() || companionStat.isSymbolicLink())) {
      throw new ProjectError(
        'InvalidPayload',
        mainT('error.projectUnsafeCompanion', { path: companionRel }),
      );
    }

    // Stage the aggregate in its current filesystem before trashing it. If
    // the OS trash operation fails, both names can be restored in place.
    const stage = join(dirname(abs), `.iris-delete-${process.pid}-${randomUUID()}`);
    const stagedDoc = join(stage, basename(abs));
    const stagedAssets = join(stage, basename(companionAbs));
    let docMoved = false;
    let assetsMoved = false;
    try {
      await fs.mkdir(stage);
      await fs.rename(abs, stagedDoc);
      docMoved = true;
      if (companionStat) {
        await fs.rename(companionAbs, stagedAssets);
        assetsMoved = true;
      }
      await trashItem(stage);
    } catch (err) {
      if (assetsMoved) await fs.rename(stagedAssets, companionAbs).catch(() => {});
      if (docMoved) await fs.rename(stagedDoc, abs).catch(() => {});
      await fs.rmdir(stage).catch(() => {});
      throw new ProjectError(
        'WriteFailed',
        mainT('error.projectDeleteFailed', {
          path: relPath,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return { path: relPath, assetCount };
  }

  /**
   * Move a document to another section of the SAME workspace and type
   * (doc.move — a human gesture; '' = the type root). The companion
   * `.assets/` directory moves with it, and the document's own relative
   * links are rebased so they keep resolving from the new depth. Changing
   * the type or the workspace is not a move.
   */
  async moveDoc(payload: { path: string; sectionPath: string }): Promise<DocMoveResult> {
    const root = this.requireRoot();
    const parsed = typeof payload?.path === 'string' ? parseDocPath(payload.path) : null;
    const target = typeof payload?.sectionPath === 'string' ? normalizeSectionPath(payload.sectionPath) : null;
    if (!parsed || target === null || !isIrisDocFileName(parsed.fileName)) {
      throw new ProjectError('InvalidPayload', mainT('error.projectMovePayload'));
    }
    await this.requireV2Layout(root);
    if (target === parsed.sectionPath) return { moves: [] };

    const from = payload.path.replace(/\\/g, '/');
    const toDir = sectionDirPath(parsed.workspacePath, parsed.type, target);
    const to = `${toDir}/${parsed.fileName}`;
    const fromAbs = this.resolveInside(root, from);
    const toAbs = this.resolveInside(root, to);
    const companionFrom = this.assetManager.companionPath(from);
    const companionTo = this.assetManager.companionPath(to);
    const companionFromAbs = this.resolveInside(root, companionFrom);
    const companionToAbs = this.resolveInside(root, companionTo);

    const stat = await fs.lstat(fromAbs).catch(() => null);
    if (!stat?.isFile()) {
      throw new ProjectError('WriteFailed', mainT('error.projectMoveMissing', { path: from }));
    }
    const companionStat = await fs.lstat(companionFromAbs).catch(() => null);
    if (companionStat && (!companionStat.isDirectory() || companionStat.isSymbolicLink())) {
      throw new ProjectError('InvalidPayload', mainT('error.projectUnsafeCompanion', { path: companionFrom }));
    }
    // A sibling of either format claims the shared `<name>.assets/` folder,
    // so any same-stem document or companion at the target is a conflict.
    const stem = parsed.fileName.replace(/\.(md|html?)$/i, '');
    const occupied = await Promise.all(
      [...['.md', '.html', '.htm'].map((ext) => join(dirname(toAbs), stem + ext)), companionToAbs].map(exists),
    );
    if (occupied.some(Boolean)) {
      throw new ProjectError('WriteConflict', mainT('error.projectMoveExists', { path: to }));
    }

    await fs.mkdir(dirname(toAbs), { recursive: true });
    try {
      await fs.rename(fromAbs, toAbs);
    } catch (err) {
      throw new ProjectError('WriteFailed', mainT('error.projectMoveFailed', { path: from, error: errorText(err) }));
    }
    if (companionStat) {
      try {
        await renameDirRobust(companionFromAbs, companionToAbs);
      } catch (err) {
        await fs.rename(toAbs, fromAbs).catch(() => {});
        throw new ProjectError('WriteFailed', mainT('error.projectMoveFailed', { path: from, error: errorText(err) }));
      }
    }
    await this.rebaseMovedDocLinks(toAbs, from, to, companionFrom, companionTo);
    // The source section stays even when emptied: sections are folders the
    // user created, not a side effect of their documents.
    return { moves: [{ from, to }] };
  }

  /**
   * Create an empty section folder (section.create — a human gesture).
   * `sectionPath` may be nested (`auth/login`); missing parents are created.
   */
  async createSection(payload: {
    workspacePath: string;
    type: DocType;
    sectionPath: string;
  }): Promise<{ sectionPath: string }> {
    const root = this.requireRoot();
    const { workspacePath, type } = payload ?? {};
    const sectionPath = typeof payload?.sectionPath === 'string' ? normalizeSectionPath(payload.sectionPath) : null;
    if (
      typeof workspacePath !== 'string' || !isValidWorkspacePath(workspacePath) ||
      typeof type !== 'string' || !isDocType(type) || !sectionPath
    ) {
      throw new ProjectError('InvalidPayload', mainT('error.sectionCreatePayload'));
    }
    await this.requireV2Layout(root);
    const rel = sectionDirPath(workspacePath, type, sectionPath);
    const abs = this.resolveInside(root, rel);
    // Case-insensitive collision check against the would-be siblings.
    const leaf = sectionPath.slice(sectionPath.lastIndexOf('/') + 1);
    const siblings = await fs.readdir(dirname(abs)).catch(() => [] as string[]);
    if (siblings.some((name) => name.toLowerCase() === leaf.toLowerCase())) {
      throw new ProjectError('WriteConflict', mainT('error.sectionExists', { path: rel }));
    }
    try {
      await fs.mkdir(abs, { recursive: true });
    } catch (err) {
      throw new ProjectError('WriteFailed', mainT('error.sectionCreateFailed', { path: rel, error: errorText(err) }));
    }
    return { sectionPath };
  }

  /**
   * Rename one section folder in place (section.rename). Only the leaf name
   * changes, so every document keeps its depth and relative links stay
   * valid. The target name must not exist yet.
   */
  async renameSection(payload: {
    workspacePath: string;
    type: DocType;
    sectionPath: string;
    newName: string;
  }): Promise<DocMoveResult & { sectionPath: string }> {
    const root = this.requireRoot();
    const { workspacePath, type } = payload ?? {};
    const sectionPath = typeof payload?.sectionPath === 'string' ? normalizeSectionPath(payload.sectionPath) : null;
    const newName = typeof payload?.newName === 'string' ? normalizeSectionPath(payload.newName) : null;
    if (
      typeof workspacePath !== 'string' || !isValidWorkspacePath(workspacePath) ||
      typeof type !== 'string' || !isDocType(type) ||
      !sectionPath || !newName || newName.includes('/')
    ) {
      throw new ProjectError('InvalidPayload', mainT('error.sectionRenamePayload'));
    }
    await this.requireV2Layout(root);
    const parent = parentSectionPath(sectionPath);
    const nextPath = parent === '' ? newName : `${parent}/${newName}`;
    if (nextPath === sectionPath) return { moves: [], sectionPath };

    const fromRel = sectionDirPath(workspacePath, type, sectionPath);
    const toRel = sectionDirPath(workspacePath, type, nextPath);
    const fromAbs = this.resolveInside(root, fromRel);
    const toAbs = this.resolveInside(root, toRel);
    const stat = await fs.lstat(fromAbs).catch(() => null);
    if (!stat?.isDirectory() || stat.isSymbolicLink()) {
      throw new ProjectError('WriteFailed', mainT('error.sectionMissing', { path: fromRel }));
    }
    // Case-only renames are legal (`auth` → `Auth`); anything else that
    // already exists — on any file system — is a conflict.
    const caseOnly = nextPath.toLowerCase() === sectionPath.toLowerCase();
    const siblings = await fs.readdir(dirname(toAbs)).catch(() => [] as string[]);
    if (!caseOnly && siblings.some((name) => name.toLowerCase() === newName.toLowerCase())) {
      throw new ProjectError('WriteConflict', mainT('error.sectionExists', { path: toRel }));
    }

    const docs: string[] = [];
    const walk = async (abs: string, rel: string): Promise<void> => {
      for (const entry of await fs.readdir(abs, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.toLowerCase().endsWith('.assets')) {
          await walk(join(abs, entry.name), `${rel}/${entry.name}`);
        } else if (entry.isFile() && isIrisDocFileName(entry.name)) {
          docs.push(`${rel}/${entry.name}`);
        }
      }
    };
    await walk(fromAbs, fromRel);

    try {
      if (caseOnly) {
        // Windows/macOS treat both spellings as one entry: hop through a
        // temporary name so the case change actually lands.
        const hop = `${fromAbs}.rename-${process.pid}-${randomUUID()}`;
        await renameDirRobust(fromAbs, hop);
        await renameDirRobust(hop, toAbs);
      } else {
        await renameDirRobust(fromAbs, toAbs);
      }
    } catch (err) {
      throw new ProjectError('WriteFailed', mainT('error.sectionRenameFailed', { path: fromRel, error: errorText(err) }));
    }
    return {
      sectionPath: nextPath,
      moves: docs.map((from) => ({ from, to: `${toRel}${from.slice(fromRel.length)}` })),
    };
  }

  /** Rebase a moved Markdown document's relative links; best effort. */
  private async rebaseMovedDocLinks(
    abs: string,
    from: string,
    to: string,
    companionFrom: string,
    companionTo: string,
  ): Promise<void> {
    if (docFormatOf(to) !== 'markdown') return;
    try {
      const text = await fs.readFile(abs, 'utf8');
      const next = rebaseMarkdownLinks(text, from, to, (target) =>
        target === from
          ? to
          : target === companionFrom || target.startsWith(`${companionFrom}/`)
            ? companionTo + target.slice(companionFrom.length)
            : target,
      );
      if (next !== text) await writeFileAtomic(abs, next);
    } catch (err) {
      logger.warn('project', `link rebase failed after moving ${from} -> ${to}`, err);
    }
  }

  /** Refuse writes into a project whose .iris/ is not layout v2. */
  private async requireV2Layout(root: string): Promise<void> {
    const state = await detectLayout(root);
    if (state === 'legacy' || state === 'mixed') {
      throw new ProjectError('LegacyLayout', mainT('error.projectLegacyLayout'));
    }
  }

  /**
   * Idempotent protocol scaffold (project.init / cold start §4 冷启动):
   * ensure the four typed folders and write/refresh the
   * `<iris-software>` block in AGENTS.md plus any existing vendor entry files
   * (§3A maintains vendor entries; never creates absent ones). Touching the
   * project root requires explicit user confirmation in the UI — the single
   * sanctioned exception to 尊重边界.
   *
   */
  async initIris(): Promise<ProjectInitResult> {
    const root = this.requireRoot();
    await this.requireV2Layout(root);
    const defaultAbs = this.resolveInside(root, DEFAULT_WORKSPACE_PATH);

    const createdFolders: string[] = [];
    for (const t of DOC_TYPES) {
      const dir = join(defaultAbs, t);
      if (!(await exists(dir))) {
        await fs.mkdir(dir, { recursive: true });
        createdFolders.push(`${DEFAULT_WORKSPACE_PATH}/${t}`);
      }
    }

    const externalPath = join(defaultAbs, EXTERNAL_PATHS_FILE);
    const createdExternalFile = !(await exists(externalPath));
    if (createdExternalFile) await writeFileAtomic(externalPath, '');

    await this.initializeProjectSettings(root);
    if (this.projectPromptConflicts.length === 0) await ensureProjectLayoutVersion(root);
    const settings = await readProjectSettings(root);
    const participants = settings.settings.agentContext.entries;

    // A migration conflict has no project-layer truth yet. Preserve every
    // candidate and initialize only the software layer until the user chooses.
    const syncOne = (rel: string) =>
      this.projectPromptConflicts.length > 0
        ? syncEntryFile(join(root, rel))
        : syncPromptEntryFile(join(root, rel), settings.settings.prompts.project);

    const a = await syncOne('AGENTS.md');
    const agentsMd: ProjectInitResult['agentsMd'] = !a.existed
      ? 'created'
      : a.action === 'unchanged'
        ? 'already-has-section'
        : a.action === 'updated'
          ? 'updated'
          : 'appended';

    // Only the explicit project list participates. Initialization recreates a
    // missing selected entry, but never enrolls an unrelated vendor file.
    const vendorEntries: ProjectInitResult['vendorEntries'] = [];
    const foreignEntries: string[] = [];
    for (const rel of FOREIGN_AGENT_ENTRIES) {
      if (await exists(join(root, rel))) foreignEntries.push(rel);
      if (participants.includes(rel)) {
        const { action } = await syncOne(rel);
        vendorEntries.push({ path: rel, action });
      }
    }

    logger.info(
      'project',
      `init: folders=[${createdFolders.join(', ')}] agents=${agentsMd} vendor=[${vendorEntries.map((v) => `${v.path}:${v.action}`).join(', ')}]`,
    );
    const result: ProjectInitResult = {
      createdFolders,
      createdExternalFile,
      agentsMd,
      vendorEntries,
      foreignEntries,
    };
    return result;
  }

  // ── prompt governance (issue: iris软件提示词治理) ────────────────────

  /**
   * Read-only governance snapshot for the open project: the `<iris-software>`
   * block state in AGENTS.md (always listed) + any existing vendor entries,
   * and the synchronized project-prompt state.
   */
  async softwarePromptState(): Promise<SoftwarePromptState> {
    const root = this.requireRoot();
    const settings = await readProjectSettings(root);
    const participants = settings.settings.agentContext.entries;
    const entries = await Promise.all(
      participants.map((rel) => this.entryStatus(root, rel, rel === 'AGENTS.md')),
    );
    const desired = settings.settings.prompts.project;
    const projectEntries = await this.projectPromptEntryStatuses(root, desired, participants);
    const hasPartial = projectEntries.some(
      (entry) => entry.state === 'duplicate' || entry.state === 'write-failed',
    );
    const hasDrift = projectEntries.some(
      (entry) => entry.state === 'drifted' || entry.state === 'missing',
    );
    const error = settings.error ?? this.projectSettingsError;
    return {
      softwareText: buildSoftwareBlock().trimEnd(),
      entries,
      availableEntries: WRITABLE_ENTRIES.filter((entry) => !participants.includes(entry)),
      project: {
        state: this.projectPromptConflicts.length > 0
          ? 'conflict'
          : error
            ? 'invalid-settings'
            : hasPartial
              ? 'partial'
              : hasDrift
                ? 'drifted'
                : desired === ''
                  ? 'missing'
                  : 'synced',
        text: desired,
        conflicts: this.projectPromptConflicts,
        entries: projectEntries,
        error,
      },
    };
  }

  /**
   * Read-only content view of the governed prompt layers + the assembled
   * injection an agent receives — the text behind the freshness badges, for the
   * settings 软件提示词 viewer. Pure read (never writes).
   */
  async contextPreview(): Promise<ContextPreview> {
    return assembleContextPreview(this.requireRoot());
  }

  private async entryStatus(
    root: string,
    rel: string,
    isStandard: boolean,
  ): Promise<SoftwareEntryStatus> {
    try {
      const text = await fs.readFile(this.resolveInside(root, rel), 'utf8');
      const { state } = classifySoftwareBlock(text);
      return { path: rel, isStandard, state };
    } catch {
      return { path: rel, isStandard, state: 'no-entry' };
    }
  }

  /** Reconcile both managed layers in one participating entry file. */
  async syncSoftwareEntry(relPath: string): Promise<SoftwarePromptState> {
    const root = this.requireRoot();
    const settings = await readProjectSettings(root);
    if (!settings.exists || settings.error) {
      throw new ProjectError('WriteFailed', settings.error ?? 'Project settings is missing');
    }
    if (!settings.settings.agentContext.entries.includes(relPath)) {
      throw new ProjectError('InvalidPayload', `Entry is not participating: ${relPath}`);
    }
    await this.syncPromptEntry(root, relPath, settings.settings.prompts.project);
    this.emit('promptChanged');
    return this.softwarePromptState();
  }

  /** Reconcile every participating entry from the two canonical sources. */
  async syncAllPromptEntries(): Promise<SoftwarePromptState> {
    const root = this.requireRoot();
    const settings = await readProjectSettings(root);
    if (!settings.exists || settings.error) {
      throw new ProjectError('WriteFailed', settings.error ?? 'Project settings is missing');
    }
    for (const rel of settings.settings.agentContext.entries) {
      await this.syncPromptEntry(root, rel, settings.settings.prompts.project);
    }
    this.emit('promptChanged');
    return this.softwarePromptState();
  }

  /** Enroll an entry in project settings first, then materialize both layers. */
  async addPromptEntry(
    relPath: string,
    expectedRevision: string,
  ): Promise<{ snapshot: ProjectSettingsFileSnapshot; prompt: SoftwarePromptState['project'] }> {
    if (!WRITABLE_ENTRIES.includes(relPath)) {
      throw new ProjectError('InvalidPayload', `Unsupported prompt entry: ${relPath}`);
    }
    const root = this.requireRoot();
    const current = await readProjectSettings(root);
    if (!current.exists || current.error) {
      throw new ProjectError('WriteFailed', current.error ?? 'Project settings is missing');
    }
    const snapshot = await updateProjectEntries(
      root,
      [...current.settings.agentContext.entries, relPath],
      expectedRevision,
    );
    await this.syncPromptEntry(root, relPath, snapshot.settings.prompts.project);
    this.emit('promptChanged');
    return { snapshot, prompt: (await this.softwarePromptState()).project };
  }

  /** Remove both blocks before removing the entry from the desired target set. */
  async removePromptEntry(
    relPath: string,
    expectedRevision: string,
  ): Promise<{ snapshot: ProjectSettingsFileSnapshot; prompt: SoftwarePromptState['project'] }> {
    if (relPath === 'AGENTS.md') {
      throw new ProjectError('InvalidPayload', 'AGENTS.md is the required Iris entry');
    }
    const root = this.requireRoot();
    const current = await readProjectSettings(root);
    if (!current.exists || current.error) {
      throw new ProjectError('WriteFailed', current.error ?? 'Project settings is missing');
    }
    if (!current.settings.agentContext.entries.includes(relPath)) {
      throw new ProjectError('InvalidPayload', `Entry is not participating: ${relPath}`);
    }
    await removePromptEntryBlocks(this.resolveInside(root, relPath));
    let snapshot: ProjectSettingsFileSnapshot;
    try {
      snapshot = await updateProjectEntries(
        root,
        current.settings.agentContext.entries.filter((entry) => entry !== relPath),
        expectedRevision,
      );
    } catch (err) {
      await this.syncPromptEntry(root, relPath, current.settings.prompts.project).catch(() => {});
      throw err;
    }
    this.projectPromptWriteErrors.delete(relPath);
    this.emit('promptChanged');
    return { snapshot, prompt: (await this.softwarePromptState()).project };
  }

  /** Commit the canonical JSON value with CAS, then project it to entry files. */
  async syncProjectPrompt(
    text: string,
    expectedRevision: string,
  ): Promise<{ snapshot: ProjectSettingsFileSnapshot; prompt: SoftwarePromptState['project'] }> {
    if (typeof text !== 'string') {
      throw new ProjectError('InvalidPayload', mainT('error.projectPromptPayload'));
    }
    const root = this.requireRoot();
    const normalized = normalizePromptBody(text);
    const current = await readProjectSettings(root);
    const snapshot = !current.exists && this.projectPromptConflicts.length > 0
      ? await initializeProjectSettingsFile(
          root,
          normalized,
          ['AGENTS.md', ...(await this.existingEntryPaths(root)).filter((path) => path !== 'AGENTS.md')],
          expectedRevision,
        )
      : await updateProjectPrompt(root, normalized, expectedRevision);
    this.projectPromptConflicts = [];
    this.projectSettingsError = null;
    for (const rel of snapshot.settings.agentContext.entries) {
      await this.syncPromptEntry(root, rel, normalized);
    }
    this.emit('promptChanged');
    return { snapshot, prompt: (await this.softwarePromptState()).project };
  }

  /** Back-compatible alias: a repair now restores both managed layers. */
  async restoreProjectPromptEntry(relPath: string): Promise<SoftwarePromptState> {
    return this.syncSoftwareEntry(relPath);
  }

  /**
   * Create a peer workspace `.iris/<name>/` (workspace.create — a HUMAN
   * gesture, agents never create workspaces unasked). Workspaces never nest
   * and always start with the four typed folders plus external.txt, so a
   * new workspace is immediately visible.
   */
  async createWorkspace(payload: { name: string }): Promise<{ path: string }> {
    const root = this.requireRoot();
    const trimmed = typeof payload?.name === 'string' ? payload.name.trim() : '';
    const nameError = validateWorkspaceName(trimmed);
    if (nameError === 'invalid') {
      throw new ProjectError('InvalidPayload', mainT('error.workspaceInvalidName', { name: trimmed }));
    }
    if (nameError === 'reserved') {
      throw new ProjectError('InvalidPayload', mainT('error.workspaceReservedName', { name: trimmed }));
    }
    await this.requireV2Layout(root);
    const wsPath = workspaceRootPath(trimmed);
    const wsAbs = this.resolveInside(root, wsPath);
    // Case-insensitive collision check, so `Spike` and `spike` cannot both
    // exist on a case-sensitive file system either.
    const siblings = await fs.readdir(this.resolveInside(root, IRIS_DIR)).catch(() => [] as string[]);
    if (siblings.some((entry) => entry.toLowerCase() === trimmed.toLowerCase()) || (await exists(wsAbs))) {
      throw new ProjectError('WriteFailed', mainT('error.workspaceExists', { path: wsPath }));
    }
    await fs.mkdir(wsAbs, { recursive: true });
    for (const t of DOC_TYPES) {
      await fs.mkdir(join(wsAbs, t), { recursive: true });
    }
    await writeFileAtomic(join(wsAbs, EXTERNAL_PATHS_FILE), '');
    return { path: wsPath };
  }

  // ──────────────────────────────────────────────────────────────────

  private requireRoot(): string {
    if (!this.projectRoot) throw new ProjectError('NoProject', mainT('error.projectNoProject'));
    return this.projectRoot;
  }

  /** Path-traversal guard: resolved path must stay under the project root. */
  private resolveInside(root: string, relPath: string): string {
    const abs = normalize(resolve(root, relPath));
    if (abs !== root && !abs.startsWith(root + sep)) {
      throw new ProjectError('OutsideProject', mainT('error.projectOutsideRoot', { path: relPath }));
    }
    return abs;
  }

  private async existingEntryPaths(root: string): Promise<string[]> {
    const paths: string[] = [];
    for (const rel of WRITABLE_ENTRIES) {
      if (await exists(join(root, rel))) paths.push(rel);
    }
    return paths;
  }

  private async readProjectPrompt(
    root: string,
    rel: string,
  ): Promise<{ path: string; blocks: ReturnType<typeof parseProjectBlocks> }> {
    try {
      const source = await fs.readFile(this.resolveInside(root, rel), 'utf8');
      return { path: rel, blocks: parseProjectBlocks(source) };
    } catch {
      return { path: rel, blocks: [] };
    }
  }

  private async initializeProjectSettings(root: string): Promise<void> {
    const settings = await readProjectSettings(root);
    this.projectSettingsError = settings.error;
    this.projectPromptConflicts = [];
    this.projectPromptWriteErrors.clear();

    if (settings.exists) {
      if (!settings.error && !settings.entryListExplicit) {
        const entries = [
          'AGENTS.md',
          ...(await this.existingEntryPaths(root)).filter((path) => path !== 'AGENTS.md'),
        ];
        await updateProjectEntries(root, entries, settings.revision);
      }
      this.emit('promptChanged');
      return;
    }

    const paths = await this.existingEntryPaths(root);
    const snapshots = await Promise.all(paths.map((rel) => this.readProjectPrompt(root, rel)));
    const candidates = snapshots.flatMap(({ path, blocks }) =>
      blocks.filter((block) => block.body !== '').map((block) => ({ path, text: block.body })),
    );
    const bodies = [...new Set(candidates.map((item) => item.text))];
    const hasDuplicate = snapshots.some((item) => item.blocks.length > 1);

    if (bodies.length > 1 || hasDuplicate) {
      this.projectPromptConflicts = candidates;
      this.emit('promptChanged');
      return;
    }

    await initializeProjectSettingsFile(
      root,
      bodies[0] ?? '',
      ['AGENTS.md', ...paths.filter((path) => path !== 'AGENTS.md')],
      MISSING_PROJECT_SETTINGS_REVISION,
    );
    this.emit('promptChanged');
  }

  private async reconcileProjectPromptChanges(
    root: string,
    changes: FsIrisChangedEvent['changes'],
  ): Promise<void> {
    if (this.projectRoot !== root) return;
    for (const change of changes) this.projectPromptWriteErrors.delete(change.path);
    const settings = await readProjectSettings(root);
    this.projectSettingsError = settings.error;
    this.emit('promptChanged');
  }

  private async reconcileProjectSettingsChange(root: string): Promise<void> {
    if (this.projectRoot !== root) return;
    const settings = await readProjectSettings(root);
    this.projectSettingsError = settings.error ?? (!settings.exists ? 'Project settings is missing' : null);
    if (settings.exists && !settings.error) {
      this.projectPromptConflicts = [];
    }
    this.emit('promptChanged');
  }

  private async syncPromptEntry(root: string, rel: string, body: string): Promise<void> {
    if (!WRITABLE_ENTRIES.includes(rel)) {
      throw new ProjectError('InvalidPayload', `Unsupported prompt entry: ${rel}`);
    }
    const abs = this.resolveInside(root, rel);
    try {
      await syncPromptEntryFile(abs, body);
      this.projectPromptWriteErrors.delete(rel);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.projectPromptWriteErrors.set(rel, message);
      logger.warn('project', `prompt projection failed for ${abs}`, err);
    }
  }

  private async projectPromptEntryStatuses(
    root: string,
    desired: string,
    participants: readonly string[],
  ): Promise<ProjectPromptEntryStatus[]> {
    const statuses: ProjectPromptEntryStatus[] = [];
    for (const path of participants) {
      const isStandard = path === 'AGENTS.md';
      let source: string | null = null;
      try {
        source = await fs.readFile(this.resolveInside(root, path), 'utf8');
      } catch {
        // A participating entry remains visible when its file is missing.
      }
      const blocks = source === null ? [] : parseProjectBlocks(source);
      const writeError = this.projectPromptWriteErrors.get(path) ?? null;
      let state: ProjectPromptEntryStatus['state'];
      // A malformed entry is deterministically reported as duplicate even
      // when the attempted projection also recorded the same failure. This
      // keeps the state useful instead of making it depend on watcher timing.
      if (blocks.length > 1) state = 'duplicate';
      else if (writeError) state = 'write-failed';
      else if (desired === '' && blocks.length === 0) state = 'synced';
      else if (blocks.length === 0) state = 'missing';
      else if (blocks[0]?.body === desired && !blocks[0].hasAttributes) state = 'synced';
      else state = 'drifted';
      statuses.push({
        path,
        isStandard,
        state,
        text: blocks[0]?.body ?? null,
        error: writeError ?? (blocks.length > 1 ? 'Multiple <iris-project> blocks' : null),
      });
    }
    return statuses;
  }

  private startWatcher(root: string, generation: number): void {
    const irisAbs = join(root, IRIS_DIR);
    const entryPaths = WRITABLE_ENTRIES.map((rel) => join(root, rel));
    this.watcher = chokidar.watch([irisAbs, ...entryPaths], {
      ignoreInitial: true,
      // Editors/agents writing files produce write bursts; wait for quiet.
      awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
    });

    const push = (kind: FsIrisChangedEvent['changes'][number]['kind']) => (path: string) => {
      // A callback already queued by an old watcher must never be relabeled as
      // the newly active project after a switch.
      if (this.projectRoot !== root) return;
      const rel = path.slice(root.length + 1).split(sep).join('/');
      if ((WRITABLE_ENTRIES as readonly string[]).includes(rel)) {
        this.pendingPromptChanges.push({ kind, path: rel });
      } else {
        this.pendingChanges.push({ kind, path: rel });
      }
      this.scheduleFlush();
    };

    this.watcher
      .on('add', push('add'))
      .on('change', push('change'))
      .on('unlink', push('unlink'))
      .on('addDir', push('addDir'))
      .on('unlinkDir', push('unlinkDir'))
      .on('ready', () => {
        if (this.projectRoot !== root || this.watcherGeneration !== generation) return;
        this.watcherRetryAttempt = 0;
        this.emit('healthChanged', { domain: 'project-watcher', state: 'healthy' });
      })
      .on('error', (err) => this.handleWatcherError(root, generation, err));
  }

  private handleWatcherError(root: string, generation: number, error: unknown): void {
    if (this.projectRoot !== root || this.watcherGeneration !== generation) return;
    logger.warn('project', `watcher error for ${root}`, error);
    this.emit('healthChanged', { domain: 'project-watcher', state: 'degraded', error });
    if (this.watcherRetryTimer) return;
    const delay = Math.min(30_000, 1_000 * (2 ** this.watcherRetryAttempt));
    this.watcherRetryAttempt += 1;
    this.watcherRetryTimer = setTimeout(() => {
      this.watcherRetryTimer = null;
      void this.rebuildWatcher(root, generation);
    }, delay);
  }

  private async rebuildWatcher(root: string, generation: number): Promise<void> {
    if (this.projectRoot !== root || this.watcherGeneration !== generation) return;
    const previous = this.watcher;
    this.watcher = null;
    await previous?.close().catch(() => {});
    if (this.projectRoot !== root || this.watcherGeneration !== generation) return;
    try {
      this.startWatcher(root, generation);
    } catch (error) {
      this.handleWatcherError(root, generation, error);
    }
  }

  /** Debounce: agents touch several files per task; one batch, one rescan. */
  private scheduleFlush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (!this.projectRoot) return;
      const root = this.projectRoot;
      const irisChanges = this.pendingChanges;
      const promptChanges = this.pendingPromptChanges;
      this.pendingChanges = [];
      this.pendingPromptChanges = [];
      if (irisChanges.length > 0) {
        this.emit('irisChanged', { projectRoot: root, changes: irisChanges } satisfies FsIrisChangedEvent);
      }
      const settingsChanged = irisChanges.some(
        (change) => change.path === PROJECT_SETTINGS_PATH,
      );
      if (promptChanges.length > 0 || settingsChanged) {
        this.promptReconcileTail = this.promptReconcileTail
          .then(async () => {
            if (settingsChanged) await this.reconcileProjectSettingsChange(root);
            if (promptChanges.length > 0) {
              await this.reconcileProjectPromptChanges(root, promptChanges);
            }
            this.emit('healthChanged', { domain: 'prompt-projection', state: 'healthy' });
          })
          .catch((err) => {
            logger.warn('project', 'project prompt reconciliation failed', err);
            this.emit('healthChanged', {
              domain: 'prompt-projection',
              state: 'degraded',
              error: err,
            });
          });
      }
    }, DEBOUNCE_MS);
  }
}

/** Remove the frontmatter block (first `--- ... ---`) from raw text.
 *  Shares the renderer's splitter so BOM-bearing and trailing-blank fence
 *  lines are stripped identically on both sides. */
export function stripFrontmatter(raw: string): string {
  return splitFrontmatter(raw).body;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Rename a directory. On Windows a watched directory (chokidar holds a
 * handle on it) refuses `rename` with EPERM/EACCES/EBUSY even though its
 * entries can still be moved; fall back to moving the entries one by one
 * and removing the emptied source.
 */
export async function renameDirRobust(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw err;
  }
  await fs.mkdir(to, { recursive: true });
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) await renameDirRobust(src, dst);
    else await fs.rename(src, dst);
  }
  await fs.rmdir(from).catch((err) => {
    logger.warn('project', `could not remove emptied directory ${from}`, err);
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.access(path);
    return true;
  } catch {
    return false;
  }
}
