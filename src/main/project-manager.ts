/**
 * @file src/main/project-manager.ts
 * @purpose Current-project lifecycle: open/close, chokidar watch over .iris/,
 *   debounced change batching, and the read queries (scan / raw tree /
 *   doc read) scoped to the open project.
 *
 * Each window has its own ProjectManager and current project.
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
import { checkDocumentSize, readDocumentText } from './document-read';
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
  SectionDeleteMode,
  SectionDeleteResult,
  FsIrisChangedEvent,
  FsResyncReason,
  ScanReason,
  IrisScanResult,
  ProjectInitResult,
  ProjectPromptEntryStatus,
  ProjectPromptConflict,
  ProjectToolbarAction,
  RawTreeNode,
  ProjectCompatibility,
  PromptSyncAllResult,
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
  sectionLeafName,
  parseDocPath,
  LAYOUT_VERSION,
  PROJECT_SETTINGS_PATH,
  rebaseMarkdownLinks,
  sectionDirPath,
  validateWorkspaceName,
  workspaceRootPath,
} from '@shared/layout';
import { splitFrontmatter } from '@shared/markdown-utils';
import { placeholderTitleFor } from '@shared/document-title';
import { filenameSlug } from '@shared/filename-maintenance';
import { previewFilenames, applyFilenames, filenameSelectionPreview, type FilenamePlan } from './filename-maintenance';
import {
  docFormatOf,
  htmlDocSkeleton,
  isIrisDocFileName,
  readHtmlDocMetadata,
  type DocFormat,
} from '@shared/html-doc';
import { REPORT_STATUS } from '@shared/document-status';
import {
  clearScanCache,
  detectLayout,
  invalidateScanCache,
  parseFrontmatter,
  scanProject,
  scanRawTree,
} from './iris-scanner';
import { scanDocPaths } from '@shared/scan-merge';
import {
  FOREIGN_AGENT_ENTRIES,
  SOFTWARE_PROMPT_CHANGELOG,
  SOFTWARE_PROMPT_VERSION,
} from './iris-templates';
import {
  assembleContextPreview,
  removePromptEntryBlocks,
  syncEntryFile,
  syncPromptEntryFile,
  type EntrySyncResult,
} from './agent-injection';
import {
  classifySoftwareBlock,
  buildSoftwareBlock,
  docSkeleton,
  normalizePromptBody,
  parseProjectBlocks,
} from './software-prompt';
import {
  compareRankedSections,
  parseSectionOrder,
  removeFromSectionOrder,
  renameInSectionOrder,
  sectionRanks,
  serializeSectionOrder,
  spliceIntoSectionOrder,
  SECTION_ORDER_FILE,
} from '@shared/section-order';
import { logger } from './logger';
import { AssetManager } from './asset-manager';
import { EXTERNAL_PATHS_FILE, ExternalPathManager } from './external-path-manager';
import { mainT } from './i18n';
import { writeFileAtomic } from './atomic-write';
import { withStructureLock } from './structure-lock';
import { mkdirNoReplace, renameNoReplace, TargetExistsError } from './no-replace-rename';
import {
  ensureProjectLayoutVersion,
  MISSING_PROJECT_SETTINGS_REVISION,
  PROJECT_SETTINGS_VERSION,
  readProjectSettingsVersions,
  recordSoftwarePromptVersion,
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
      | 'InvalidLayout',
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

/** Quiet period before a watcher batch is delivered. */
const FLUSH_QUIET_MS = 150;
/**
 * Upper bound on how long a batch may keep growing. Without it, a writer
 * producing an event every <150 ms (an agent streaming documents) would
 * postpone every refresh until it stopped (issue 2026-12-02).
 */
const FLUSH_MAX_WAIT_MS = 1_000;

export interface ScanRequestOptions {
  /** Re-read every document, ignoring the parse cache. */
  force?: boolean;
  /** Why the scan was requested (diagnostics only). */
  reason?: ScanReason;
}

type SettingsInitPlan =
  | { kind: 'none' }
  | { kind: 'entries'; revision: string; entries: string[] }
  | { kind: 'create'; project: string; entries: string[] }
  | { kind: 'conflict'; conflicts: ProjectPromptConflict[] };

export interface ProjectManagerOptions {
  /** Running Iris version, recorded with the software-prompt high-water mark. */
  appVersion?: string;
}

export class ProjectManager extends EventEmitter {
  constructor(private readonly options: ProjectManagerOptions = {}) {
    super();
  }

  private readonly assetManager = new AssetManager();
  private readonly externalPathManager = new ExternalPathManager();
  private projectRoot: string | null = null;
  private filenamePlan: FilenamePlan | null = null;
  private watcher: FSWatcher | null = null;
  private pendingChanges: FsIrisChangedEvent['changes'] = [];
  private pendingPromptChanges: FsIrisChangedEvent['changes'] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  /** When the first event of the pending batch arrived (0 = no batch). */
  private batchStartedAt = 0;
  /** True only between the current watcher's `ready` and its next error/close. */
  private watcherReady = false;
  /** Watcher events since the last scan, and that scan's document paths:
   *  a reconciliation scan that finds a difference no event explained is
   *  evidence of a missed notification, and is logged as such. */
  private eventsSinceScan = 0;
  /** Structural operations (structure lock) run since the last scan. */
  private structuralWritesSinceScan = 0;
  private lastScanPaths: Set<string> | null = null;
  private scanSerial = 0;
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
      // Opening never writes prompt state (issue: 实现提示词的版本管理): it
      // only inspects settings and legacy entry blocks. Creating settings,
      // importing a legacy project prompt and every entry-file write wait for
      // an explicit, confirmed user action.
      if (prepared.scan.hasIris && !prepared.scan.layoutError) {
        await this.inspectProjectSettings(prepared.root);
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
      this.handleWatcherError(prepared.root, this.watcherGeneration, err);
    }
    logger.info('project', `opened ${prepared.root} (hasIris=${prepared.scan.hasIris})`);
    return prepared.scan;
  }

  /** Back-compatible one-shot open used by non-transactional callers/tests. */
  async open(root: string): Promise<IrisScanResult> {
    return this.activatePrepared(await this.prepareOpen(root));
  }

  async close(): Promise<void> {
    this.filenamePlan = null;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.batchStartedAt = 0;
    this.watcherReady = false;
    this.eventsSinceScan = 0;
    this.lastScanPaths = null;
    if (this.projectRoot) clearScanCache(this.projectRoot);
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

  /**
   * Rescan the open project (projection query). The parse cache is trusted
   * only while the watcher is ready and healthy — it is what invalidates
   * cached parses — and never for a forced scan.
   */
  async scan(options: ScanRequestOptions = {}): Promise<IrisScanResult> {
    const root = this.requireRoot();
    const serial = ++this.scanSerial;
    const reason = options.reason ?? 'command';
    const trustCache = this.watcherReady && options.force !== true;
    const eventsBefore = this.eventsSinceScan;
    this.eventsSinceScan = 0;
    const ownWritesBefore = this.structuralWritesSinceScan;
    this.structuralWritesSinceScan = 0;
    const startedAt = Date.now();
    const result = await scanProject(root, { trustCache });
    if (this.projectRoot !== root) return result;
    const elapsed = Date.now() - startedAt;
    if (result.completeness?.complete === false) {
      logger.warn('scanner', `scan #${serial} (${reason}) incomplete after ${elapsed} ms`, result.completeness.issues);
    }
    // Iris's own structural operations explain their changes even when the
    // follow-up scan outruns the watcher; only unexplained ones are logged.
    this.noteReconciliation(serial, reason, eventsBefore + ownWritesBefore, result);
    return result;
  }

  /** Log documents a scan found added/removed with no watcher event to explain them. */
  private noteReconciliation(
    serial: number,
    reason: ScanReason,
    eventsBefore: number,
    result: IrisScanResult,
  ): void {
    if (result.completeness?.complete === false) return;
    const paths = scanDocPaths(result);
    const previous = this.lastScanPaths;
    this.lastScanPaths = paths;
    if (!previous || eventsBefore > 0) return;
    const added = [...paths].filter((path) => !previous.has(path));
    const removed = [...previous].filter((path) => !paths.has(path));
    if (added.length === 0 && removed.length === 0) return;
    logger.info(
      'scanner',
      `scan #${serial} (${reason}) found changes no watcher event reported`,
      { added: added.slice(0, 20), removed: removed.slice(0, 20), addedCount: added.length, removedCount: removed.length },
    );
  }

  /**
   * Ask the renderer to re-read everything once the watcher is ready. The
   * project-switch commit calls this after publishing the new scope: a
   * `ready` that fired before the scope existed was dropped by the window
   * broadcaster, so its resync is re-issued here.
   */
  requestResync(reason: FsResyncReason): void {
    const root = this.projectRoot;
    if (!root || !this.watcherReady) return;
    this.emitResync(root, reason);
  }

  private emitResync(root: string, reason: FsResyncReason): void {
    this.emit('irisChanged', { projectRoot: root, changes: [], resync: reason } satisfies FsIrisChangedEvent);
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
      raw = await readDocumentText(abs);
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
    return this.structural(() => this.assetManager.import(this.requireRoot(), payload));
  }

  async addAssociatedPath(docPath: string, targetPath: string): Promise<AssociatedPathEntry> {
    return this.structural(() => this.assetManager.addAssociated(this.requireRoot(), docPath, targetPath));
  }

  async removeAssociatedPath(docPath: string, targetPath: string): Promise<void> {
    return this.structural(() => this.assetManager.removeAssociated(this.requireRoot(), docPath, targetPath));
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
  private async writeDocUnlocked(
    relPath: string,
    content: string,
    expectedContent: string | null,
  ): Promise<{ path: string }> {
    const root = this.requireRoot();
    if (typeof content !== 'string' || (expectedContent !== null && typeof expectedContent !== 'string')) {
      throw new ProjectError('InvalidPayload', mainT('error.projectWritePayload'));
    }
    checkDocumentSize(content, relPath);
    const abs = this.resolveInside(root, relPath);
    let current: string;
    try {
      current = await readDocumentText(abs);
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
  private async createDocUnlocked(payload: {
    workspacePath: string;
    type: DocType;
    title: string;
    locale?: import('@shared/types').AppLocale;
    format?: DocFormat;
    /** Optional section below the type folder ('a' or 'a/b'); '' = type root. */
    sectionPath?: string;
  }): Promise<{ path: string }> {
    const root = this.requireRoot();
    const { workspacePath, type } = payload;
    const title = typeof payload.title === 'string'
      ? payload.title.trim() || placeholderTitleFor(payload.locale === 'zh-CN' ? 'zh-CN' : 'en-US')
      : payload.title;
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
    checkDocumentSize(title, 'document title');
    // Validate the generated body before mkdir or any write. Escaping and HTML
    // scaffolding can exceed the limit even when the title itself fits.
    const content = format === 'html' ? htmlDocSkeleton(title, REPORT_STATUS.active) : docSkeleton(type, title);
    checkDocumentSize(content, 'new document');
    await this.requireValidLayout(root);
    const extension = format === 'html' ? '.html' : '.md';
    const today = new Date();
    const datePrefix = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}-`;
    const dirRel = sectionDirPath(workspacePath, type, sectionPath);
    const limit = Math.min(160, 240 - root.length - dirRel.length - 32);
    if (limit < 16) throw new ProjectError('InvalidPayload', 'The document folder path is too long.');
    const slug = filenameSlug(title, limit).slug;
    const baseName = (type === 'issue' || type === 'report' ? datePrefix : '') + slug;
    const dirAbs = this.resolveInside(root, dirRel);
    await fs.mkdir(dirAbs, { recursive: true });

    // A sibling of either format claims the shared `<name>.assets/` directory.
    const taken = async (name: string): Promise<boolean> =>
      (await Promise.all(['.md', '.html', '.htm', '.assets'].map((ext) => exists(join(dirAbs, name + ext)))))
        .some(Boolean);
    for (let n = 1; ; n++) {
      const stem = n === 1 ? baseName : `${baseName}-${n}`;
      if (await taken(stem)) continue;
      const relPath = `${dirRel}/${stem}${extension}`;
      const abs = this.resolveInside(root, relPath);
      try {
        await fs.writeFile(abs, content, { encoding: 'utf8', flag: 'wx' });
        return { path: relPath };
      } catch (err) {
        // An external writer may win after the probe. Retry without replacing it.
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw new ProjectError('WriteFailed', mainT('error.projectCreateFailed', {
          path: relPath, error: err instanceof Error ? err.message : String(err),
        }));
      }
    }
  }

  /**
   * Delete a doc (doc.delete instruction body — a HUMAN UI gesture; the
   * software prompt's "do not delete issues" binds agent write-back, not the
   * user). Scoped to Iris document files (.md/.html) under .iris/ — the only
   * files Iris owns.
   */
  private async deleteDocUnlocked(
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
  private async moveDocUnlocked(payload: { path: string; sectionPath: string }): Promise<DocMoveResult> {
    const root = this.requireRoot();
    const parsed = typeof payload?.path === 'string' ? parseDocPath(payload.path) : null;
    const target = typeof payload?.sectionPath === 'string' ? normalizeSectionPath(payload.sectionPath) : null;
    if (!parsed || target === null || !isIrisDocFileName(parsed.fileName)) {
      throw new ProjectError('InvalidPayload', mainT('error.projectMovePayload'));
    }
    await this.requireValidLayout(root);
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
    // The checks above only give a friendly error: an agent or sync tool can
    // still create the target before the write. Both steps below refuse an
    // existing target instead of replacing it.
    const conflict = (): ProjectError =>
      new ProjectError('WriteConflict', mainT('error.projectMoveExists', { path: to }));
    let companionClaimed = false;
    if (companionStat) {
      try {
        await mkdirNoReplace(companionToAbs);
        companionClaimed = true;
      } catch (err) {
        if (err instanceof TargetExistsError) throw conflict();
        throw new ProjectError('WriteFailed', mainT('error.projectMoveFailed', { path: from, error: errorText(err) }));
      }
    }
    try {
      await renameNoReplace(fromAbs, toAbs);
    } catch (err) {
      if (companionClaimed) await fs.rmdir(companionToAbs).catch(() => {});
      if (err instanceof TargetExistsError) throw conflict();
      throw new ProjectError('WriteFailed', mainT('error.projectMoveFailed', { path: from, error: errorText(err) }));
    }
    if (companionStat) {
      try {
        // Onto the empty directory claimed above (renameDirRobust merges
        // entry by entry where the platform refuses to replace a directory).
        await renameDirRobust(companionFromAbs, companionToAbs);
      } catch (err) {
        await renameNoReplace(toAbs, fromAbs).catch((rollbackErr) => {
          logger.error('project', `could not move ${to} back to ${from} after a failed companion move`, rollbackErr);
        });
        throw new ProjectError('WriteFailed', mainT('error.projectMoveFailed', { path: from, error: errorText(err) }));
      }
    }
    await this.rebaseMovedDocLinks(toAbs, from, to, companionFrom, companionTo);
    // The source section stays even when emptied: sections are folders the
    // user created, not a side effect of their documents.
    return { moves: [{ from, to }] };
  }

  /**
   * Set the order of the direct subsections of one type folder or section
   * (section.reorder — a human gesture). `names` is the complete sibling
   * order; names that are not subsection folders are dropped. The order is
   * written to that folder's `order.txt`; documents are never touched.
   */
  private async reorderSectionsUnlocked(payload: {
    workspacePath: string;
    type: DocType;
    parentPath: string;
    names: string[];
  }): Promise<{ names: string[] }> {
    const root = this.requireRoot();
    const { workspacePath, type } = payload ?? {};
    const parentPath = typeof payload?.parentPath === 'string' ? normalizeSectionPath(payload.parentPath) : null;
    if (
      typeof workspacePath !== 'string' || !isValidWorkspacePath(workspacePath) ||
      typeof type !== 'string' || !isDocType(type) || parentPath === null ||
      !Array.isArray(payload?.names) || payload.names.some((name) => typeof name !== 'string')
    ) {
      throw new ProjectError('InvalidPayload', mainT('error.sectionReorderPayload'));
    }
    await this.requireValidLayout(root);
    const parentRel = sectionDirPath(workspacePath, type, parentPath);
    const parentAbs = this.resolveInside(root, parentRel);
    const entries = await fs.readdir(parentAbs, { withFileTypes: true }).catch(() => null);
    if (!entries) throw new ProjectError('WriteFailed', mainT('error.sectionMissing', { path: parentRel }));
    const subsections = new Set(
      entries.filter((e) => e.isDirectory() && isSectionDirName(e.name)).map((e) => e.name),
    );
    const names = parseSectionOrder(serializeSectionOrder(payload.names)).filter((name) => subsections.has(name));
    try {
      await this.writeSectionOrder(parentAbs, names);
    } catch (err) {
      throw new ProjectError(
        'WriteFailed',
        mainT('error.sectionReorderFailed', { path: parentRel, error: errorText(err) }),
      );
    }
    return { names };
  }

  /** Write a folder's `order.txt`; an empty order removes the file. */
  private async writeSectionOrder(dirAbs: string, names: readonly string[]): Promise<void> {
    const fileAbs = join(dirAbs, SECTION_ORDER_FILE);
    if (names.length === 0) {
      await fs.rm(fileAbs, { force: true });
      return;
    }
    const next = serializeSectionOrder(names);
    const current = await fs.readFile(fileAbs, 'utf8').catch(() => null);
    if (current === next) return;
    await writeFileAtomic(fileAbs, next);
  }

  /**
   * Keep an existing `order.txt` in step with a section rename or delete.
   * A folder without one stays without one. Best effort: the order is only
   * a display hint, so a failure is logged and never fails the gesture.
   */
  private async updateSectionOrder(dirAbs: string, edit: (names: string[]) => string[]): Promise<void> {
    const fileAbs = join(dirAbs, SECTION_ORDER_FILE);
    try {
      const text = await fs.readFile(fileAbs, 'utf8').catch(() => null);
      if (text === null) return;
      const names = parseSectionOrder(text);
      const next = edit(names);
      if (next.length === names.length && next.every((name, i) => name === names[i])) return;
      await this.writeSectionOrder(dirAbs, next);
    } catch (err) {
      logger.warn('project', `could not update ${fileAbs}`, err);
    }
  }

  /**
   * Create an empty section folder (section.create — a human gesture).
   * `sectionPath` may be nested (`auth/login`); missing parents are created.
   */
  private async createSectionUnlocked(payload: {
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
    await this.requireValidLayout(root);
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
  private async renameSectionUnlocked(payload: {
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
    await this.requireValidLayout(root);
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

    const docs = await listSectionDocs(fromAbs, fromRel);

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
    await this.updateSectionOrder(dirname(toAbs), (names) =>
      renameInSectionOrder(names, sectionLeafName(sectionPath), newName),
    );
    return {
      sectionPath: nextPath,
      moves: docs.map((from) => ({ from, to: `${toRel}${from.slice(fromRel.length)}` })),
    };
  }

  /**
   * Delete one section folder (section.delete — a human gesture).
   * - `keep-docs`: only the section goes. Everything inside it (documents,
   *   their `.assets/`, subsections) moves up into the parent section, and
   *   moved Markdown documents get their relative links rebased. Any name
   *   that already exists in the parent refuses the whole operation.
   * - `all`: the folder and everything in it goes to the system trash.
   */
  private async deleteSectionUnlocked(
    payload: {
      workspacePath: string;
      type: DocType;
      sectionPath: string;
      mode: SectionDeleteMode;
    },
    trashItem: (absolutePath: string) => Promise<void> = (path) => fs.rm(path, { recursive: true }),
  ): Promise<SectionDeleteResult> {
    const root = this.requireRoot();
    const { workspacePath, type, mode } = payload ?? {};
    const sectionPath = typeof payload?.sectionPath === 'string' ? normalizeSectionPath(payload.sectionPath) : null;
    if (
      typeof workspacePath !== 'string' || !isValidWorkspacePath(workspacePath) ||
      typeof type !== 'string' || !isDocType(type) || !sectionPath ||
      (mode !== 'keep-docs' && mode !== 'all')
    ) {
      throw new ProjectError('InvalidPayload', mainT('error.sectionDeletePayload'));
    }
    await this.requireValidLayout(root);
    const rel = sectionDirPath(workspacePath, type, sectionPath);
    const abs = this.resolveInside(root, rel);
    const stat = await fs.lstat(abs).catch(() => null);
    if (!stat?.isDirectory() || stat.isSymbolicLink()) {
      throw new ProjectError('WriteFailed', mainT('error.sectionMissing', { path: rel }));
    }
    const docs = await listSectionDocs(abs, rel);

    if (mode === 'all') {
      try {
        await trashItem(abs);
      } catch (err) {
        throw new ProjectError('WriteFailed', mainT('error.sectionDeleteFailed', { path: rel, error: errorText(err) }));
      }
      await this.updateSectionOrder(dirname(abs), (names) => removeFromSectionOrder(names, basename(abs)));
      return { moves: [], deleted: docs };
    }

    const parentRel = sectionDirPath(workspacePath, type, parentSectionPath(sectionPath));
    const parentAbs = dirname(abs);
    // The section's own order.txt is merged into the parent's, not lifted.
    const ownOrderAbs = join(abs, SECTION_ORDER_FILE);
    const ownOrderText = await fs.readFile(ownOrderAbs, 'utf8').catch(() => null);
    const entries = (await fs.readdir(abs)).filter((name) => name !== SECTION_ORDER_FILE);
    const taken = new Set(
      (await fs.readdir(parentAbs))
        .filter((name) => name !== basename(abs))
        .map((name) => name.toLowerCase()),
    );
    const clashes = entries.filter((name) => taken.has(name.toLowerCase()));
    if (clashes.length > 0) {
      throw new ProjectError(
        'WriteConflict',
        mainT('error.sectionDeleteConflict', { path: parentRel, names: clashes.join(', ') }),
      );
    }

    const moved: Array<{ name: string; dir: boolean }> = [];
    try {
      for (const name of entries) {
        const from = join(abs, name);
        const to = join(parentAbs, name);
        const entryStat = await fs.lstat(from);
        const dir = entryStat.isDirectory() && !entryStat.isSymbolicLink();
        if (dir) await mkdirNoReplace(to).then(() => renameDirRobust(from, to));
        else await renameNoReplace(from, to);
        moved.push({ name, dir });
      }
      if (ownOrderText !== null) await fs.rm(ownOrderAbs, { force: true });
      await fs.rmdir(abs);
    } catch (err) {
      // Put back whatever already moved so the section is left as it was.
      for (const { name, dir } of moved.reverse()) {
        const back = dir ? renameDirRobust : fs.rename;
        await back(join(parentAbs, name), join(abs, name)).catch(() => {});
      }
      if (ownOrderText !== null && !(await exists(ownOrderAbs))) {
        await fs.writeFile(ownOrderAbs, ownOrderText, 'utf8').catch(() => {});
      }
      throw new ProjectError('WriteFailed', mainT('error.sectionDeleteFailed', { path: rel, error: errorText(err) }));
    }

    // Lifted subsections take the deleted section's place in the parent's
    // order: the ones it listed first, then the rest by name.
    const ownRanks = sectionRanks(parseSectionOrder(ownOrderText ?? ''));
    const liftedOrder = moved
      .filter((entry) => entry.dir && isSectionDirName(entry.name))
      .map((entry) => ({ name: entry.name, rank: ownRanks.get(entry.name) ?? null }))
      .sort(compareRankedSections)
      .map((entry) => entry.name);
    await this.updateSectionOrder(parentAbs, (names) =>
      spliceIntoSectionOrder(names, basename(abs), liftedOrder),
    );

    const lift = (target: string): string =>
      target === rel || target.startsWith(`${rel}/`) ? parentRel + target.slice(rel.length) : target;
    const moves = docs.map((from) => ({ from, to: lift(from) }));
    for (const move of moves) {
      if (docFormatOf(move.to) !== 'markdown') continue;
      const docAbs = this.resolveInside(root, move.to);
      try {
        const text = await fs.readFile(docAbs, 'utf8');
        const next = rebaseMarkdownLinks(text, move.from, move.to, lift);
        if (next !== text) await writeFileAtomic(docAbs, next);
      } catch (err) {
        logger.warn('project', `link rebase failed after lifting ${move.from} -> ${move.to}`, err);
      }
    }
    return { moves, deleted: [] };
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

  // ── Structure-locked entry points ─────────────────────────────────
  // Every Iris-initiated change to the .iris/ tree runs under the project's
  // structure lock (structure-lock.ts), shared by all windows on the project:
  // existence checks and the writes that rely on them can no longer
  // interleave with another Iris operation.

  private structural<T>(fn: () => Promise<T>, changesMembership = true): Promise<T> {
    const root = this.requireRoot();
    return withStructureLock(root, async () => {
      if (this.projectRoot !== root) throw new ProjectError('NoProject', mainT('error.projectNoProject'));
      if (changesMembership) this.structuralWritesSinceScan += 1;
      return fn();
    });
  }

  writeDoc(relPath: string, content: string, expectedContent: string | null): Promise<{ path: string }> {
    // A save never adds or removes a document: it does not excuse a scan
    // diff in the watcher reconciliation log.
    return this.structural(() => this.writeDocUnlocked(relPath, content, expectedContent), false);
  }

  createDoc(payload: Parameters<ProjectManager['createDocUnlocked']>[0]): Promise<{ path: string }> {
    return this.structural(() => this.createDocUnlocked(payload));
  }

  deleteDoc(
    relPath: string,
    trashItem?: (absolutePath: string) => Promise<void>,
  ): Promise<{ path: string; assetCount: number }> {
    return this.structural(() => this.deleteDocUnlocked(relPath, trashItem));
  }

  moveDoc(payload: { path: string; sectionPath: string }): Promise<DocMoveResult> {
    return this.structural(() => this.moveDocUnlocked(payload));
  }

  previewFilenames(live: ReadonlySet<string>): Promise<import('@shared/filename-maintenance').FilenamePreview> {
    return this.structural(async () => {
      const root = this.requireRoot();
      await this.requireValidLayout(root);
      this.filenamePlan = await previewFilenames(root, live);
      return this.filenamePlan.preview;
    }, false);
  }

  applyFilenames(id: string, selected: string[], live: ReadonlySet<string>): Promise<import('@shared/filename-maintenance').FilenameApplyResult> {
    return this.structural(async () => {
      const root = this.requireRoot();
      const plan = this.filenamePlan;
      if (!plan || plan.root !== root || plan.preview.id !== id || !Array.isArray(selected) ||
          selected.some((path) => typeof path !== 'string')) {
        throw new ProjectError('InvalidPayload', 'Refresh the filename preview before applying.');
      }
      this.filenamePlan = null;
      const result = await applyFilenames(plan, selected, live, renameDirRobust);
      clearScanCache(root);
      return result;
    });
  }

  async previewFilenameSelection(id: string, selected: string[]): Promise<import('@shared/filename-maintenance').FilenamePreview> {
    const plan = this.filenamePlan;
    if (!plan || plan.root !== this.requireRoot() || plan.preview.id !== id || !Array.isArray(selected) ||
        selected.some((path) => typeof path !== 'string')) {
      throw new ProjectError('InvalidPayload', 'Refresh the filename preview before applying.');
    }
    const preview = await filenameSelectionPreview(plan, selected);
    if (this.filenamePlan !== plan || this.projectRoot !== plan.root) {
      throw new ProjectError('InvalidPayload', 'Refresh the filename preview before applying.');
    }
    return preview;
  }

  reorderSections(payload: Parameters<ProjectManager['reorderSectionsUnlocked']>[0]): Promise<{ names: string[] }> {
    return this.structural(() => this.reorderSectionsUnlocked(payload));
  }

  createSection(payload: Parameters<ProjectManager['createSectionUnlocked']>[0]): Promise<{ sectionPath: string }> {
    return this.structural(() => this.createSectionUnlocked(payload));
  }

  renameSection(
    payload: Parameters<ProjectManager['renameSectionUnlocked']>[0],
  ): Promise<DocMoveResult & { sectionPath: string }> {
    return this.structural(() => this.renameSectionUnlocked(payload));
  }

  deleteSection(
    payload: Parameters<ProjectManager['deleteSectionUnlocked']>[0],
    trashItem?: (absolutePath: string) => Promise<void>,
  ): Promise<SectionDeleteResult> {
    return this.structural(() => this.deleteSectionUnlocked(payload, trashItem));
  }

  createWorkspace(payload: { name: string }): Promise<{ path: string }> {
    return this.structural(() => this.createWorkspaceUnlocked(payload));
  }

  /** Refuse writes into a project with an invalid .iris/ structure. */
  private async requireValidLayout(root: string): Promise<void> {
    const state = await detectLayout(root);
    if (state === 'invalid') {
      throw new ProjectError('InvalidLayout', mainT('error.projectInvalidLayout'));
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
    await this.requireValidLayout(root);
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
    const softwareBlocked = await this.softwareHighWaterIsNewer(root);
    const syncOne = async (rel: string): Promise<EntrySyncResult> => {
      if (this.projectPromptConflicts.length > 0) {
        return softwareBlocked
          ? { existed: true, action: 'unchanged', software: 'skipped-newer', previousSoftwareVersion: null }
          : syncEntryFile(join(root, rel));
      }
      return syncPromptEntryFile(join(root, rel), settings.settings.prompts.project, {
        software: !softwareBlocked,
      });
    };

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

    await this.recordSoftwareHighWater(root);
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
    // Until the user confirms initialization, report against what it would
    // produce (pending entry list / imported legacy prompt) without writing.
    const plan = await this.planProjectSettingsInit(root, settings);
    const pendingSettingsInit = plan.kind === 'entries' || plan.kind === 'create';
    const participants = pendingSettingsInit ? plan.entries : settings.settings.agentContext.entries;
    const entries = await Promise.all(
      participants.map((rel) => this.entryStatus(root, rel, rel === 'AGENTS.md')),
    );
    const desired = plan.kind === 'create' ? plan.project : settings.settings.prompts.project;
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
      software: {
        version: SOFTWARE_PROMPT_VERSION,
        changelog: SOFTWARE_PROMPT_CHANGELOG.map((release) => ({
          ...release,
          summary: { ...release.summary },
        })),
      },
      compatibility: await this.projectCompatibility(root, entries),
      pendingSettingsInit,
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
      const { state, diskVersion } = classifySoftwareBlock(text);
      return { path: rel, isStandard, state, diskVersion };
    } catch {
      return { path: rel, isStandard, state: 'no-entry', diskVersion: null };
    }
  }

  /**
   * Version markers this build cannot fully honor (issue: 实现提示词的版本管理).
   * The software-prompt figure is the max of the settings.json high-water
   * mark and every participating entry's stamped version.
   */
  private async projectCompatibility(
    root: string,
    entries: readonly SoftwareEntryStatus[],
  ): Promise<ProjectCompatibility> {
    const versions = await readProjectSettingsVersions(root);
    const stamped = entries
      .map((entry) => entry.diskVersion)
      .filter((version): version is number => version !== null);
    const candidates = [
      ...(versions.softwarePrompt.version !== null ? [versions.softwarePrompt.version] : []),
      ...stamped,
    ];
    const promptDisk = candidates.length > 0 ? Math.max(...candidates) : null;
    const requiresNewerApp =
      (versions.settingsVersion ?? 0) > PROJECT_SETTINGS_VERSION ||
      (versions.layoutVersion ?? 0) > LAYOUT_VERSION ||
      (promptDisk ?? 0) > SOFTWARE_PROMPT_VERSION;
    return {
      settingsVersion: { disk: versions.settingsVersion, supported: PROJECT_SETTINGS_VERSION },
      layoutVersion: { disk: versions.layoutVersion, supported: LAYOUT_VERSION },
      softwarePrompt: {
        disk: promptDisk,
        supported: SOFTWARE_PROMPT_VERSION,
        writtenBy: versions.softwarePrompt.writtenBy,
      },
      requiresNewerApp,
    };
  }

  /** settings.json says a newer Iris already owns the software layer. */
  private async softwareHighWaterIsNewer(root: string): Promise<boolean> {
    const versions = await readProjectSettingsVersions(root);
    return (versions.softwarePrompt.version ?? 0) > SOFTWARE_PROMPT_VERSION;
  }

  /**
   * Raise the settings.json high-water mark once any participating entry
   * carries this build's protocol. Best effort: a settings write conflict
   * only delays the mark until the next sync. `force` (after a confirmed
   * downgrade) resets it to this build's version.
   */
  private async recordSoftwareHighWater(root: string, force = false): Promise<void> {
    try {
      const settings = await readProjectSettings(root);
      if (!settings.exists || settings.error || this.projectPromptConflicts.length > 0) return;
      const entries = await Promise.all(
        settings.settings.agentContext.entries.map((rel) =>
          this.entryStatus(root, rel, rel === 'AGENTS.md')),
      );
      if (!entries.some((entry) => entry.state === 'ok')) return;
      await recordSoftwarePromptVersion(
        root,
        SOFTWARE_PROMPT_VERSION,
        this.options.appVersion ?? 'unknown',
        { force },
      );
    } catch (err) {
      logger.warn('project', 'could not record the software prompt version', err);
    }
  }

  /** Reconcile both managed layers in one participating entry file. */
  async syncSoftwareEntry(
    relPath: string,
    options: { allowDowngrade?: boolean } = {},
  ): Promise<SoftwarePromptState> {
    const root = this.requireRoot();
    await this.initializeProjectSettings(root);
    const settings = await readProjectSettings(root);
    if (!settings.exists || settings.error) {
      throw new ProjectError('WriteFailed', settings.error ?? 'Project settings is missing');
    }
    if (!settings.settings.agentContext.entries.includes(relPath)) {
      throw new ProjectError('InvalidPayload', `Entry is not participating: ${relPath}`);
    }
    const allowDowngrade = options.allowDowngrade === true;
    await this.syncPromptEntry(root, relPath, settings.settings.prompts.project, { allowDowngrade });
    await this.recordSoftwareHighWater(root, allowDowngrade);
    this.emit('promptChanged');
    return this.softwarePromptState();
  }

  /**
   * Reconcile every participating entry from the two canonical sources.
   * Only ever invoked by an explicit, user-confirmed action. Initializes
   * project settings first when that is still pending. Software blocks
   * written by a newer Iris are never overwritten here.
   */
  async syncAllPromptEntries(): Promise<SoftwarePromptState> {
    const root = this.requireRoot();
    await this.initializeProjectSettings(root);
    const settings = await readProjectSettings(root);
    if (!settings.exists || settings.error) {
      throw new ProjectError('WriteFailed', settings.error ?? 'Project settings is missing');
    }
    const desired = settings.settings.prompts.project;
    const highWaterNewer = await this.softwareHighWaterIsNewer(root);
    const result: PromptSyncAllResult = { upgraded: [], skippedNewer: [] };
    for (const rel of settings.settings.agentContext.entries) {
      const software = await this.entryStatus(root, rel, rel === 'AGENTS.md');
      const writeSoftware = software.state !== 'newer' && !highWaterNewer;
      if (!writeSoftware) result.skippedNewer.push(rel);
      const synced = await this.syncPromptEntry(root, rel, desired, { software: writeSoftware });
      if (
        synced?.software === 'updated' &&
        synced.previousSoftwareVersion !== null &&
        synced.previousSoftwareVersion < SOFTWARE_PROMPT_VERSION
      ) {
        result.upgraded.push({ path: rel, from: synced.previousSoftwareVersion });
      }
    }
    await this.recordSoftwareHighWater(root);
    this.emit('promptChanged');
    return { ...(await this.softwarePromptState()), lastSync: result };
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
    const current = await this.initializedSettingsFor(root, expectedRevision);
    const snapshot = await updateProjectEntries(
      root,
      [...current.settings.agentContext.entries, relPath],
      current.revision,
    );
    await this.syncPromptEntry(root, relPath, snapshot.settings.prompts.project);
    await this.recordSoftwareHighWater(root);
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
    const current = await this.initializedSettingsFor(root, expectedRevision);
    if (!current.settings.agentContext.entries.includes(relPath)) {
      throw new ProjectError('InvalidPayload', `Entry is not participating: ${relPath}`);
    }
    await removePromptEntryBlocks(this.resolveInside(root, relPath));
    let snapshot: ProjectSettingsFileSnapshot;
    try {
      snapshot = await updateProjectEntries(
        root,
        current.settings.agentContext.entries.filter((entry) => entry !== relPath),
        current.revision,
      );
    } catch (err) {
      await this.syncPromptEntry(root, relPath, current.settings.prompts.project).catch(() => {});
      throw err;
    }
    this.projectPromptWriteErrors.delete(relPath);
    this.emit('promptChanged');
    return { snapshot, prompt: (await this.softwarePromptState()).project };
  }

  /**
   * Settings for an explicit entry-list edit. The caller's revision must match
   * what it saw; a still-pending initialization (seen by the renderer as the
   * pre-init revision) is applied first as part of the same user action.
   */
  private async initializedSettingsFor(
    root: string,
    expectedRevision: string,
  ): Promise<ProjectSettingsFileSnapshot> {
    let current = await readProjectSettings(root);
    if (current.revision !== expectedRevision) {
      throw new ProjectError('WriteConflict', 'Project settings changed on disk; reload and retry');
    }
    const plan = await this.planProjectSettingsInit(root, current);
    if (plan.kind === 'entries' || plan.kind === 'create') {
      await this.initializeProjectSettings(root);
      current = await readProjectSettings(root);
    }
    if (!current.exists || current.error) {
      throw new ProjectError('WriteFailed', current.error ?? 'Project settings is missing');
    }
    return current;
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
    let snapshot: ProjectSettingsFileSnapshot;
    if (!current.exists && !current.error) {
      // First explicit save creates settings (resolving any legacy conflict
      // with the text the user chose) and enrolls the existing entries.
      snapshot = await initializeProjectSettingsFile(
        root,
        normalized,
        ['AGENTS.md', ...(await this.existingEntryPaths(root)).filter((path) => path !== 'AGENTS.md')],
        expectedRevision,
      );
    } else {
      const plan = await this.planProjectSettingsInit(root, current);
      if (plan.kind === 'entries' && current.revision === expectedRevision) {
        await updateProjectEntries(root, plan.entries, current.revision);
        snapshot = await updateProjectPrompt(root, normalized, (await readProjectSettings(root)).revision);
      } else {
        snapshot = await updateProjectPrompt(root, normalized, expectedRevision);
      }
    }
    this.projectPromptConflicts = [];
    this.projectSettingsError = null;
    for (const rel of snapshot.settings.agentContext.entries) {
      await this.syncPromptEntry(root, rel, normalized);
    }
    await this.recordSoftwareHighWater(root);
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
  private async createWorkspaceUnlocked(payload: { name: string }): Promise<{ path: string }> {
    const root = this.requireRoot();
    const trimmed = typeof payload?.name === 'string' ? payload.name.trim() : '';
    const nameError = validateWorkspaceName(trimmed);
    if (nameError === 'invalid') {
      throw new ProjectError('InvalidPayload', mainT('error.workspaceInvalidName', { name: trimmed }));
    }
    if (nameError === 'reserved') {
      throw new ProjectError('InvalidPayload', mainT('error.workspaceReservedName', { name: trimmed }));
    }
    await this.requireValidLayout(root);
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

  /**
   * What initializing project settings WOULD write, computed read-only:
   * - entries : settings.json exists but has no explicit entry list;
   * - create  : no settings.json; import the unique legacy project prompt;
   * - conflict: legacy entries disagree, the user must pick a version;
   * - none    : nothing to initialize.
   */
  private async planProjectSettingsInit(
    root: string,
    settings?: ProjectSettingsFileSnapshot,
  ): Promise<SettingsInitPlan> {
    const current = settings ?? await readProjectSettings(root);
    const existing = await this.existingEntryPaths(root);
    const entries = ['AGENTS.md', ...existing.filter((path) => path !== 'AGENTS.md')];
    if (current.exists) {
      return !current.error && !current.entryListExplicit
        ? { kind: 'entries', revision: current.revision, entries }
        : { kind: 'none' };
    }
    if (current.error) return { kind: 'none' };
    const snapshots = await Promise.all(existing.map((rel) => this.readProjectPrompt(root, rel)));
    const candidates = snapshots.flatMap(({ path, blocks }) =>
      blocks.filter((block) => block.body !== '').map((block) => ({ path, text: block.body })),
    );
    const bodies = [...new Set(candidates.map((item) => item.text))];
    if (bodies.length > 1 || snapshots.some((item) => item.blocks.length > 1)) {
      return { kind: 'conflict', conflicts: candidates };
    }
    return { kind: 'create', project: bodies[0] ?? '', entries };
  }

  /** Read-only open/recovery inspection: records errors and conflicts, writes nothing. */
  private async inspectProjectSettings(root: string, generation = this.watcherGeneration): Promise<void> {
    const settings = await readProjectSettings(root);
    const plan = await this.planProjectSettingsInit(root, settings);
    // A watcher recovery may finish after switching or reopening this root.
    if (this.projectRoot !== root || this.watcherGeneration !== generation) return;
    this.projectSettingsError = settings.error;
    this.projectPromptWriteErrors.clear();
    this.projectPromptConflicts = plan.kind === 'conflict' ? plan.conflicts : [];
    this.emit('promptChanged');
  }

  /** Apply the settings initialization plan. Only explicit user actions call this. */
  private async initializeProjectSettings(root: string): Promise<void> {
    const settings = await readProjectSettings(root);
    this.projectSettingsError = settings.error;
    this.projectPromptWriteErrors.clear();
    const plan = await this.planProjectSettingsInit(root, settings);
    this.projectPromptConflicts = plan.kind === 'conflict' ? plan.conflicts : [];
    if (plan.kind === 'entries') {
      await updateProjectEntries(root, plan.entries, plan.revision);
    } else if (plan.kind === 'create') {
      await initializeProjectSettingsFile(
        root,
        plan.project,
        plan.entries,
        MISSING_PROJECT_SETTINGS_REVISION,
      );
    }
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

  private async syncPromptEntry(
    root: string,
    rel: string,
    body: string,
    options: { allowDowngrade?: boolean; software?: boolean; project?: boolean } = {},
  ): Promise<EntrySyncResult | null> {
    if (!WRITABLE_ENTRIES.includes(rel)) {
      throw new ProjectError('InvalidPayload', `Unsupported prompt entry: ${rel}`);
    }
    const abs = this.resolveInside(root, rel);
    // A newer Iris's high-water mark blocks software writes for every entry,
    // even one whose block was deleted or reset by an older build.
    const software =
      options.software !== false &&
      (options.allowDowngrade === true || !(await this.softwareHighWaterIsNewer(root)));
    try {
      const result = await syncPromptEntryFile(abs, body, {
        software,
        ...(options.project !== undefined ? { project: options.project } : {}),
        ...(options.allowDowngrade ? { allowDowngrade: true } : {}),
      });
      this.projectPromptWriteErrors.delete(rel);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.projectPromptWriteErrors.set(rel, message);
      logger.warn('project', `prompt projection failed for ${abs}`, err);
      return null;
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
    // Until `ready`, changes are not reported (ignoreInitial), so cached
    // parses cannot be trusted either.
    this.watcherReady = false;
    const entryPaths = WRITABLE_ENTRIES.map((rel) => join(root, rel));
    // Start from the existing root, but descend only into .iris and prompt
    // entry ancestors. Missing explicit watch targets can make chokidar emit
    // ready before the .iris crawl finishes, swallowing immediate edits as
    // initial files. The parent subscription also covers .iris recreation.
    const watcher = chokidar.watch(root, {
      ignored: (path) => {
        const abs = normalize(path);
        return abs !== root && abs !== irisAbs && !abs.startsWith(`${irisAbs}${sep}`)
          && !entryPaths.some((entry) => entry === abs || entry.startsWith(`${abs}${sep}`));
      },
      ignoreInitial: true,
      // Editors/agents writing files produce write bursts; wait for quiet.
      awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
    });
    this.watcher = watcher;
    const isCurrent = (): boolean => this.projectRoot === root
      && this.watcherGeneration === generation && this.watcher === watcher;

    const push = (kind: FsIrisChangedEvent['changes'][number]['kind']) => (path: string) => {
      // A callback already queued by an old watcher must never be relabeled as
      // the current project, including a rebuild or reopening the same root.
      if (!isCurrent()) return;
      const abs = normalize(path);
      const rel = abs.slice(root.length + 1).split(sep).join('/');
      if ((WRITABLE_ENTRIES as readonly string[]).includes(rel)) {
        this.pendingPromptChanges.push({ kind, path: rel });
      } else if (abs === irisAbs || abs.startsWith(`${irisAbs}${sep}`)) {
        invalidateScanCache(root, abs);
        this.eventsSinceScan += 1;
        this.pendingChanges.push({ kind, path: rel });
      } else {
        return;
      }
      this.scheduleFlush();
    };

    watcher
      .on('add', push('add'))
      .on('change', push('change'))
      .on('unlink', push('unlink'))
      .on('addDir', push('addDir'))
      .on('unlinkDir', push('unlinkDir'))
      .on('ready', () => {
        // An initial crawl can emit ready after error. Only its replacement
        // can establish a trustworthy subscription again.
        if (!isCurrent() || this.watcherRetryTimer) return;
        this.watcherRetryAttempt = 0;
        this.watcherReady = true;
        this.emit('healthChanged', { domain: 'project-watcher', state: 'healthy' });
        // Files written after the last scan but before the watcher took over
        // were treated as initial and never reported: re-read everything.
        this.emitResync(root, 'watcher-ready');
        // Prompt-only consumers do not subscribe to document resyncs, and
        // cached settings errors/conflicts may have changed during the gap.
        this.promptReconcileTail = this.promptReconcileTail
          .then(async () => {
            if (isCurrent()) await this.inspectProjectSettings(root, generation);
          })
          .catch((error) => {
            if (!isCurrent()) return;
            logger.warn('project', 'prompt inspection after watcher readiness failed', error);
            this.emit('healthChanged', { domain: 'prompt-projection', state: 'degraded', error });
          });
      })
      .on('error', (err) => {
        if (isCurrent()) this.handleWatcherError(root, generation, err);
      });
  }

  private handleWatcherError(root: string, generation: number, error: unknown): void {
    if (this.projectRoot !== root || this.watcherGeneration !== generation) return;
    logger.warn('project', `watcher error for ${root}`, error);
    // Events may have been lost: stop trusting cached parses until a new
    // watcher is ready (its resync re-reads everything).
    this.watcherReady = false;
    clearScanCache(root);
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
    this.watcherReady = false;
    await previous?.close().catch(() => {});
    if (this.projectRoot !== root || this.watcherGeneration !== generation) return;
    try {
      this.startWatcher(root, generation);
    } catch (error) {
      this.handleWatcherError(root, generation, error);
    }
  }

  /**
   * Debounce: agents touch several files per task; one batch, one rescan.
   * The batch is delivered after FLUSH_QUIET_MS without events, or at the
   * latest FLUSH_MAX_WAIT_MS after its first event.
   */
  private scheduleFlush(): void {
    const now = Date.now();
    if (this.batchStartedAt === 0) this.batchStartedAt = now;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    const delay = Math.max(0, Math.min(FLUSH_QUIET_MS, this.batchStartedAt + FLUSH_MAX_WAIT_MS - now));
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.batchStartedAt = 0;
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
    }, delay);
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
/** Every Iris document below a section folder (companion `.assets/` skipped). */
async function listSectionDocs(abs: string, rel: string): Promise<string[]> {
  const docs: string[] = [];
  const walk = async (dirAbs: string, dirRel: string): Promise<void> => {
    for (const entry of await fs.readdir(dirAbs, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.toLowerCase().endsWith('.assets')) {
        await walk(join(dirAbs, entry.name), `${dirRel}/${entry.name}`);
      } else if (entry.isFile() && isIrisDocFileName(entry.name)) {
        docs.push(`${dirRel}/${entry.name}`);
      }
    }
  };
  await walk(abs, rel);
  return docs;
}

/** Folder names the scanner projects as sections (not hidden, not `.assets`). */
function isSectionDirName(name: string): boolean {
  return !name.startsWith('.') && !name.toLowerCase().endsWith('.assets');
}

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
