/**
 * Managed document assets. A document owns exactly one sibling directory:
 * `<document-name>.assets/`. Disk entries are owned resources. The optional
 * artifacts.txt list records review targets without transferring ownership.
 */
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { remark } from 'remark';
import type {
  ArtifactEdit, ArtifactEditResult, AssetImage,
  ArtifactEntry,
  AssetFolderListing, AssetFolderRequest,
  AssetEntry,
  AssetImportPayload,
  AssetImportResult,
  AssetInventory,
  AssetKind,
} from '@shared/types';
import { docFormatOf, extractHtmlReferences, isIrisDocFileName } from '@shared/html-doc';
import { detectImageBytes, readImageSize } from '@shared/image-signature';
import { mainT } from './i18n';
import { writeFileAtomic } from './atomic-write';
import { readDocumentText } from './document-read';
import { IRIS_DIR, companionAssetPath, parseDocPath } from '@shared/layout';
import { ARTIFACTS_FILE, appendPath, matchesListName, removePath, replacePath, parsePathList, pathKey, resolveInputPath, resolveStoredPath, storedPathFor, isInside as within } from './path-list';
import { childSegments, listDirectory } from './quick-access-manager';

interface MarkdownNode {
  type?: string;
  url?: string;
  identifier?: string;
  children?: MarkdownNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
}

interface AssetReference {
  source: string;
  kind: AssetKind;
  target: string;
  offset: number;
}

interface DetectedFile {
  kind: AssetKind;
  mimeType: string;
  extension: string;
}

export class AssetError extends Error {
  constructor(
    public readonly code:
      | 'InvalidPayload'
      | 'ReadFailed'
      | 'WriteFailed'
      | 'UnsupportedType'
      | 'TooLarge'
      | 'Referenced',
    message: string,
  ) {
    super(`[AssetManager] ${code}: ${message}`);
    this.name = 'AssetError';
  }
}

export class AssetManager {
  private undo: { token: string; directory: string; before: string; after: string } | undefined;

  async list(projectRoot: string, docPath: string): Promise<AssetInventory> {
    const doc = await this.requireDocument(projectRoot, docPath);
    const directoryPath = companionPath(docPath);
    const directoryAbs = resolveInside(projectRoot, directoryPath);
    await requireSafeDirectoryIfPresent(projectRoot, directoryAbs);

    let raw: string;
    try {
      raw = await readDocumentText(doc.abs);
    } catch (err) {
      throw new AssetError('ReadFailed', messageFor(mainT('error.assetRead', { path: docPath }), err));
    }

    const references = collectReferences(projectRoot, docPath, raw.replace(/\r\n?/g, '\n'));
    const referenceMap = new Map<string, AssetReference[]>();
    for (const ref of references) {
      const key = pathKey(ref.target);
      const current = referenceMap.get(key) ?? [];
      current.push(ref);
      referenceMap.set(key, current);
    }

    const assets: AssetEntry[] = [];
    const physicalPaths = new Set<string>();
    let directoryExists = false;
    try {
      const entries = await fs.readdir(directoryAbs, { withFileTypes: true });
      directoryExists = true;
      for (const entry of entries) {
        if (matchesListName(entry.name, ARTIFACTS_FILE)) continue;
        if (!entry.isFile() && !entry.isDirectory()) continue;
        const abs = join(directoryAbs, entry.name);
        const key = pathKey(abs);
        const refs = referenceMap.get(key) ?? [];
        let stat: Awaited<ReturnType<typeof fs.stat>>;
        try {
          stat = await fs.stat(abs);
        } catch (err) {
          // An external edit may remove an entry after readdir. Continue the
          // inventory, and let the reference pass report this file as missing.
          if (isNotFound(err)) continue;
          throw err;
        }
        if (!stat.isFile() && !stat.isDirectory()) continue;
        physicalPaths.add(key);
        const detected = detectStoredFile(entry.name);
        assets.push({
          path: toProjectPath(projectRoot, abs),
          absolutePath: abs,
          modifiedAt: stat.mtimeMs,
          markdownUrl: refs[0]?.source ?? markdownUrlFor(docPath, toProjectPath(projectRoot, abs)),
          name: entry.name,
          kind: stat.isDirectory() ? 'directory' : detected.kind,
          mimeType: detected.mimeType,
          size: stat.isDirectory() ? null : stat.size,
          referenceCount: refs.length,
          exists: true,
        });
      }
    } catch (err) {
      if (!isNotFound(err)) {
        throw new AssetError(
          'ReadFailed',
          messageFor(mainT('error.assetList', { path: directoryPath }), err),
        );
      }
    }

    for (const [key, refs] of referenceMap) {
      if (physicalPaths.has(key)) continue;
      const first = refs[0];
      if (!first) continue;
      const target = first.target;
      const managed = isInside(directoryAbs, target);
      if (!managed || pathKey(dirname(target)) !== pathKey(directoryAbs) || matchesListName(basename(target), ARTIFACTS_FILE)) continue;
      let stat: Awaited<ReturnType<typeof fs.stat>> | null = null;
      try {
        stat = await fs.lstat(target);
      } catch {
        stat = null;
      }
      const detected = detectStoredFile(basename(target));
      assets.push({
        path: toProjectPath(projectRoot, target),
        absolutePath: target,
        markdownUrl: first.source,
        name: basename(target),
        kind: first.kind === 'image' ? 'image' : detected.kind,
        mimeType: detected.mimeType,
        size: stat?.isFile() ? stat.size : null,
        referenceCount: refs.length,
        exists: Boolean(stat?.isFile()),
      });
    }

    assets.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
      a.name.localeCompare(b.name, undefined, { numeric: true }));
    const manifest = await readManifest(directoryAbs);
    return {
      docPath,
      directoryPath,
      directoryExists,
      revision: manifestRevision(manifest),
      sourceRevision: manifestRevision(raw),
      references: references.map(({ target, offset }) => ({ absolutePath: target, offset })),
      assets,
      artifacts: await this.parseArtifacts(projectRoot, docPath, manifest),
    };
  }

  private async registration(root: string, doc: string, target: string): Promise<ArtifactEntry> {
    if (typeof target !== 'string' || !target.trim() || /[\r\n\u0000]/.test(target)) throw invalidTarget();
    const absolute = resolveInputPath(root, target.trim()).absolutePath;
    if (!absolute) throw invalidTarget();
    const [entry] = await this.parseArtifacts(root, doc, storedPathFor(root, absolute));
    if (entry?.error === 'invalid') throw invalidTarget();
    if (!entry?.exists) throw new AssetError('InvalidPayload', mainT('error.artifactMissing', { path: target }));
    return entry;
  }

  async addArtifact(root: string, doc: string, target: string): Promise<ArtifactEntry> {
    await this.requireDocument(root, doc);
    const directory = resolveInside(root, companionPath(doc));
    await requireSafeDirectoryIfPresent(root, directory);
    const entry = await this.registration(root, doc, target);
    const current = await readManifest(directory);
    const existing = (await this.parseArtifacts(root, doc, current))
      .find(a => a.absolutePath && pathKey(a.absolutePath) === pathKey(entry.absolutePath!));
    if (existing) return existing;
    await fs.mkdir(directory, { recursive: true });
    await saveManifest(directory, current, appendPath(current, entry.path));
    return entry;
  }

  async removeArtifact(root: string, doc: string, target: string): Promise<void> {
    await this.requireDocument(root, doc);
    const directory = resolveInside(root, companionPath(doc));
    await requireSafeDirectoryIfPresent(root, directory);
    const raw = await readManifest(directory);
    const next = removePath(raw, root, target);
    if (next === raw) throw new AssetError('InvalidPayload', mainT('error.artifactNotFound', { path: target }));
    await saveManifest(directory, raw, next);
  }

  /** Commit one UI gesture in one write. Undo data never crosses the IPC boundary. */
  async editArtifacts(root: string, { docPath, revision, change }: ArtifactEdit): Promise<ArtifactEditResult> {
    const owner = await this.requireDocument(root, docPath);
    const directory = resolveInside(root, companionPath(docPath));
    await requireSafeDirectoryIfPresent(root, directory);
    const before = await readManifest(directory);
    if (manifestRevision(before) !== revision) throw listChanged();
    let after = before;
    let changed = 0;
    if (change.kind === 'undo') {
      const undo = this.undo;
      if (!undo || undo.token !== change.token || undo.directory !== directory || before !== undo.after) {
        throw listChanged();
      }
      after = undo.before;
      changed = 1;
    } else if (change.kind === 'remove') {
      if (!Array.isArray(change.paths)) throw invalidTarget();
      for (const path of new Set(change.paths)) {
        if (typeof path !== 'string') throw invalidTarget();
        const next = removePath(after, root, path);
        if (next === after) throw listChanged();
        after = next;
        changed++;
      }
    } else {
      const rows = (await parsePathList(before, root)).entries;
      const seen = new Set(rows.flatMap(row => row.absolutePath ? [pathKey(row.absolutePath)] : []));
      if (change.kind === 'replace') {
        if (!rows.some(row => row.storedPath === change.path)) throw listChanged();
        const entry = await this.registration(root, docPath, change.targetPath);
        if (seen.has(pathKey(entry.absolutePath!))) {
          throw new AssetError('InvalidPayload', mainT('error.artifactDuplicate'));
        }
        after = replacePath(before, root, change.path, entry.path);
        changed = 1;
      } else if (change.kind === 'register' && Array.isArray(change.paths)) {
        for (const target of change.paths) {
          const entry = await this.registration(root, docPath, target);
          const key = pathKey(entry.absolutePath!);
          if (seen.has(key)) continue;
          seen.add(key);
          after = appendPath(after, entry.path);
          changed++;
        }
      } else throw invalidTarget();
    }
    if (before === after) return { changed: 0 };
    const current = await this.requireDocument(root, docPath);
    if (owner.stat.dev !== current.stat.dev || owner.stat.ino !== current.stat.ino) throw listChanged();
    await requireSafeDirectoryIfPresent(root, directory);
    await fs.mkdir(directory, { recursive: true });
    await saveManifest(directory, before, after);
    this.undo = change.kind === 'undo' ? undefined : { token: randomUUID(), directory, before, after };
    return this.undo ? { changed, undoToken: this.undo.token } : { changed };
  }

  async resolveArtifact(projectRoot: string, docPath: string, targetPath: string, childPath = ''): Promise<string> {
    await this.requireDocument(projectRoot, docPath);
    const directory = resolveInside(projectRoot, companionPath(docPath));
    await requireSafeDirectoryIfPresent(projectRoot, directory);
    const target = resolveStoredPath(projectRoot, targetPath).absolutePath;
    if (!target) throw invalidTarget();
    // Revalidate this registration on every open, including thumbnail requests.
    // Stat only the requested target, not every file in the manifest per image.
    const raw = await readManifest(directory);
    const matching = raw.split(/\r?\n/).map(line => line.trim()).find(line => {
      if (!line || line.startsWith('#')) return false;
      const path = resolveStoredPath(projectRoot, line).absolutePath;
      return path && pathKey(path) === pathKey(target);
    });
    const [stored] = matching ? await this.parseArtifacts(projectRoot, docPath, matching) : [];
    if (!stored?.exists) throw new AssetError('InvalidPayload', mainT('error.artifactNotFound', { path: targetPath }));
    const child = await safeChild(target, childPath);
    if (childPath && classify(projectRoot, docPath, child, null)?.origin !== stored.origin) throw invalidTarget();
    return child;
  }

  private async parseArtifacts(root: string, doc: string, raw: string): Promise<ArtifactEntry[]> {
    const { entries } = await parsePathList(raw, root, true);
    const distinct = Array.from(new Map(entries.map(row => [row.storedPath, row])).values());
    return Promise.all(distinct.map(async row => {
      const { absolutePath: abs, storedPath: path, name, kind, exists } = row;
      const info = abs ? classify(root, doc, abs, kind) : null;
      const invalid = !info || (exists && !(await safeOrigin(root, doc, abs!, info.origin)));
      return {
        path, name, kind: invalid ? null : kind, exists: !invalid && exists,
        ...(abs && { absolutePath: abs }),
        ...(row.modifiedAt !== undefined && { modifiedAt: row.modifiedAt }),
        size: row.size ?? null, ...info,
        error: invalid ? row.error === 'unsupported-platform' ? row.error : 'invalid' : row.error,
      };
    }));
  }

  /** A preview may only read a companion file or an explicitly registered target. */
  async readImage(root: string, request: AssetFolderRequest): Promise<AssetImage> {
    const { docPath, targetPath, childPath } = request;
    const target = resolveStoredPath(root, targetPath).absolutePath;
    if (!target) throw invalidTarget();
    let path: string;
    if (classify(root, docPath, target, null)?.origin === 'resource') {
      await this.requireDocument(root, docPath);
      const directory = resolveInside(root, companionPath(docPath));
      await requireSafeDirectoryIfPresent(root, directory);
      const base = await safeChild(directory, relative(directory, target).split(sep).join('/'));
      path = await safeChild(base, childPath);
    } else {
      path = await this.resolveArtifact(root, docPath, targetPath, childPath);
    }
    if (detectStoredFile(path).kind !== 'image' || !(await fs.lstat(path)).isFile()) throw invalidTarget();
    const file = await fs.open(path, 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || stat.size > 24 * 1024 * 1024) throw invalidTarget();
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw invalidTarget();
        offset += bytesRead;
      }
      const raster = detectImageBytes(bytes);
      if (raster) {
        const size = readImageSize(bytes, raster.mimeType);
        if (size && size.width * size.height > 64_000_000) throw invalidTarget();
        return { bytes, mimeType: raster.mimeType };
      }
      // SVG is only consumed by the image decoder, never inserted into the DOM.
      if (extname(path).toLowerCase() === '.svg' && bytes.length <= 4 * 1024 * 1024 &&
          /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(bytes.toString('utf8', 0, 4096))) {
        return { bytes, mimeType: 'image/svg+xml' };
      }
      throw invalidTarget();
    } finally {
      await file.close();
    }
  }

  async listFolder(root: string, request: AssetFolderRequest): Promise<AssetFolderListing> {
    const { docPath, targetPath, childPath } = request;
    await this.requireDocument(root, docPath);
    const directory = resolveInside(root, companionPath(docPath));
    await requireSafeDirectoryIfPresent(root, directory);
    const target = resolveStoredPath(root, targetPath).absolutePath;
    if (!target) throw invalidTarget();
    const local = classify(root, docPath, target, 'directory')?.origin === 'resource';
    const folder = local
      ? await safeChild(directory, relative(directory, target).split(sep).join('/'))
      : await this.resolveArtifact(root, docPath, targetPath);
    const parent = await safeChild(folder, childPath);
    const origin = classify(root, docPath, folder, 'directory')?.origin;
    if (!origin || classify(root, docPath, parent, 'directory')?.origin !== origin) throw invalidTarget();
    const listing = await listDirectory(parent, childPath);
    const children = await Promise.all(listing.children.map(async (item): Promise<ArtifactEntry> => {
      const info = classify(root, docPath, item.absolutePath, item.kind === 'directory' ? 'directory' : 'file');
      const valid = info?.origin === origin && item.kind !== 'other';
      const stat = valid ? await fs.lstat(item.absolutePath).catch(() => null) : null;
      const exists = !!stat && (item.kind === 'directory' ? stat.isDirectory() : stat.isFile());
      return {
        path: item.childPath, absolutePath: item.absolutePath, name: item.name, exists,
        size: stat?.isFile() ? stat.size : null, ...(stat && { modifiedAt: stat.mtimeMs }),
        kind: item.kind === 'other' ? null : item.kind, ...info, error: !valid ? 'invalid' : exists ? null : 'unreadable',
      };
    }));
    return { children, total: listing.total };
  }

  async createFolder(
    root: string, doc: string, name: string, source?: string,
    publish: (commit: () => Promise<void>) => Promise<void> = commit => commit(),
    folder = '',
  ): Promise<void> {
    const directory = await importDestination(root, doc, folder);
    const leaf = source ? basename(source) : name.trim();
    if (!leaf || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(leaf) || leaf.toLowerCase() === ARTIFACTS_FILE) throw invalidTarget();
    const target = join(directory, leaf);
    const checkDestination = async () => {
      const { stat } = await this.requireDocument(root, doc);
      await importDestination(root, doc, folder);
      const existing = await fs.lstat(target).catch(err => {
        if (!isNotFound(err)) throw err;
        return null;
      });
      if (existing) {
        throw Object.assign(new Error(mainT('error.assetFolderExists', { name: leaf })), { code: 'EEXIST' });
      }
      return stat;
    };
    if (!source) return publish(async () => {
      await checkDestination();
      await fs.mkdir(directory, { recursive: true });
      await fs.mkdir(target);
    });

    const owner = await checkDestination();
    const sourceStat = await fs.lstat(source);
    const real = await fs.realpath(source);
    const dest = join(await fs.realpath(dirname(directory)), basename(directory));
    if (!isAbsolute(source) || !sourceStat.isDirectory() || within(real, dest) || within(dest, real)) throw invalidTarget();

    // Keep partial copies outside the .iris tree and off the project write
    // queue. Only publish the completed tree, on the same volume, under lock.
    const staging = await fs.mkdtemp(join(root, '.iris-import-'));
    const created: string[] = [];
    async function copyTree(from: string, to: string): Promise<void> {
      for (const child of await fs.readdir(from, { withFileTypes: true })) {
        const path = join(to, child.name);
        if (child.isDirectory()) {
          await fs.mkdir(path);
          created.push(path);
          await copyTree(join(from, child.name), path);
        } else if (child.isFile()) {
          await fs.copyFile(join(from, child.name), path, fs.constants.COPYFILE_EXCL);
          created.push(path);
        } else throw invalidTarget();
      }
    }
    try {
      await copyTree(real, staging);
      await publish(async () => {
        const current = await checkDestination();
        if (owner.dev !== current.dev || owner.ino !== current.ino) {
          throw new AssetError('WriteFailed', mainT('error.assetOwnerChanged', { path: doc }));
        }
        await fs.mkdir(directory, { recursive: true });
        await fs.rename(staging, target);
      });
    }
    catch (err) {
      for (const path of created.reverse()) {
        const stat = await fs.lstat(path).catch(() => null);
        if (stat?.isDirectory()) await fs.rmdir(path).catch(() => {});
        else if (stat?.isFile()) await fs.unlink(path).catch(() => {});
      }
      await fs.rmdir(staging).catch(() => {});
      throw err;
    }
  }

  async import(
    projectRoot: string,
    payload: AssetImportPayload,
  ): Promise<AssetImportResult> {
    await this.requireDocument(projectRoot, payload.docPath);
    if (!payload.name || !payload.bytes || typeof payload.mimeType !== 'string') {
      throw new AssetError('InvalidPayload', mainT('error.assetPayloadRequired'));
    }
    const bytes = Buffer.from(payload.bytes);
    const detected = detectImportedFile(payload.name, payload.mimeType);

    const directoryAbs = await importDestination(projectRoot, payload.docPath, payload.folder);
    const directoryExisted = await pathExists(directoryAbs);
    await fs.mkdir(directoryAbs, { recursive: true });

    const stem = sanitizeStem(payload.name);
    const target = await allocateUniqueName(directoryAbs, stem, detected.extension);

    try {
      await writeFileAtomic(target, bytes);
    } catch (err) {
      if (!directoryExisted) await fs.rmdir(directoryAbs).catch(() => {});
      throw new AssetError(
        'WriteFailed',
        messageFor(mainT('error.assetWrite', { name: payload.name }), err),
      );
    }

    const path = toProjectPath(projectRoot, target);
    return {
      path,
      markdownUrl: markdownUrlFor(payload.docPath, path),
      name: basename(target),
      kind: detected.kind,
      mimeType: detected.mimeType,
      size: bytes.length,
    };
  }

  async managedFileCount(projectRoot: string, docPath: string): Promise<number> {
    await this.requireDocument(projectRoot, docPath);
    const directory = resolveInside(projectRoot, companionPath(docPath));
    await requireSafeDirectoryIfPresent(projectRoot, directory);
    async function count(folder: string): Promise<number> {
      let total = 0;
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        if (folder === directory && matchesListName(entry.name, ARTIFACTS_FILE)) continue;
        total += entry.isDirectory() ? await count(join(folder, entry.name)) : 1;
      }
      return total;
    }
    return (await pathExists(directory)) ? count(directory) : 0;
  }

  companionPath(docPath: string): string {
    return companionPath(docPath);
  }

  private async requireDocument(
    projectRoot: string,
    docPath: string,
  ): Promise<{ abs: string; stat: import('node:fs').Stats }> {
    const portable = docPath.replace(/\\/g, '/');
    if (!parseDocPath(portable) || !isIrisDocFileName(portable)) {
      throw new AssetError('InvalidPayload', mainT('error.assetNotIrisDocument', { path: docPath }));
    }
    const abs = resolveInside(projectRoot, docPath);
    const stat = await fs.lstat(abs).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink()) {
      throw new AssetError('InvalidPayload', mainT('error.assetDocumentNotFile', { path: docPath }));
    }
    const real = await fs.realpath(abs).catch(() => null);
    if (!real) throw new AssetError('ReadFailed', mainT('error.assetDocumentResolve', { path: docPath }));
    resolveInside(await fs.realpath(projectRoot), real);
    return { abs, stat };
  }
}

function companionPath(docPath: string): string {
  return companionAssetPath(docPath);
}

function invalidTarget(): AssetError {
  return new AssetError('InvalidPayload', mainT('error.artifactInvalid'));
}

function classify(root: string, doc: string, absolute: string, kind: string | null) {
  if (!within(root, absolute)) return { origin: 'outside' as const };
  const projectPath = toProjectPath(root, absolute);
  if (!within(join(root, IRIS_DIR), absolute)) return { origin: 'project' as const, projectPath };
  const companion = join(root, companionPath(doc));
  if (within(companion, absolute) && pathKey(companion) !== pathKey(absolute) &&
      !(pathKey(dirname(absolute)) === pathKey(companion) && matchesListName(basename(absolute), ARTIFACTS_FILE))) {
    return { origin: 'resource' as const, projectPath, markdownUrl: markdownUrlFor(doc, projectPath) };
  }
  if (kind !== 'directory' && pathKey(join(root, doc)) !== pathKey(absolute) &&
      parseDocPath(projectPath) && isIrisDocFileName(projectPath) &&
      !projectPath.split('/').slice(1).some(part => part.startsWith('.') || part.toLowerCase().endsWith('.assets'))) {
    return { origin: 'document' as const, projectPath };
  }
  return null;
}

async function safeOrigin(root: string, doc: string, path: string, expected: string): Promise<boolean> {
  const real = await fs.realpath(path).catch(() => null);
  if (!real) return false;
  const realRoot = await fs.realpath(root);
  return classify(realRoot, doc, real, null)?.origin === expected &&
    (expected === 'outside' || pathKey(join(realRoot, relative(root, path))) === pathKey(real));
}

async function safeChild(root: string, child: string): Promise<string> {
  let path = root;
  for (const part of childSegments(child)) {
    path = join(path, part);
    if ((await fs.lstat(path)).isSymbolicLink()) throw invalidTarget();
  }
  if (!within(await fs.realpath(root), await fs.realpath(path))) throw invalidTarget();
  return path;
}

async function importDestination(root: string, doc: string, folder = ''): Promise<string> {
  const directory = resolveInside(root, companionPath(doc));
  await requireSafeDirectoryIfPresent(root, directory);
  if (folder === '') return directory;
  const target = await safeChild(directory, folder);
  if (!(await fs.lstat(target)).isDirectory()) throw invalidTarget();
  return target;
}

async function readManifest(directory: string): Promise<string> {
  const file = join(directory, ARTIFACTS_FILE);
  try {
    if (!(await fs.lstat(file)).isFile()) throw invalidTarget();
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if (isNotFound(err)) return '';
    throw err;
  }
}

function manifestRevision(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function listChanged(): AssetError {
  return new AssetError('WriteFailed', mainT('error.artifactListChanged'));
}

async function saveManifest(directory: string, before: string, after: string): Promise<void> {
  await writeFileAtomic(join(directory, ARTIFACTS_FILE), after, {
    validateBeforeReplace: async () => {
      if (await readManifest(directory) !== before) throw listChanged();
    },
  });
}

function collectReferences(projectRoot: string, docPath: string, markdown: string): AssetReference[] {
  if (docFormatOf(docPath) === 'html') {
    return extractHtmlReferences(markdown, true).flatMap(({ source, kind, offset = 0 }) => {
      const target = resolveMarkdownTarget(projectRoot, docPath, source);
      return target ? [{ source, kind, target, offset }] : [];
    });
  }
  let tree: MarkdownNode;
  try {
    tree = remark().parse(markdown) as MarkdownNode;
  } catch {
    return [];
  }
  const definitions = new Map<string, string>();
  walk(tree, (node) => {
    if (node.type === 'definition' && node.identifier && node.url) {
      definitions.set(node.identifier.toLowerCase(), node.url);
    }
  });

  const references: AssetReference[] = [];
  walk(tree, (node) => {
    let source: string | undefined;
    let kind: AssetKind = 'attachment';
    if (node.type === 'image') {
      source = node.url;
      kind = 'image';
    } else if (node.type === 'link') {
      source = node.url;
    } else if (node.type === 'imageReference' && node.identifier) {
      source = definitions.get(node.identifier.toLowerCase());
      kind = 'image';
    } else if (node.type === 'linkReference' && node.identifier) {
      source = definitions.get(node.identifier.toLowerCase());
    }
    if (!source) return;
    const target = resolveMarkdownTarget(projectRoot, docPath, source);
    if (target) references.push({ source, kind, target, offset: node.position?.start?.offset ?? 0 });
  });
  return references;
}

function walk(node: MarkdownNode, visit: (node: MarkdownNode) => void): void {
  visit(node);
  node.children?.forEach((child) => walk(child, visit));
}

function resolveMarkdownTarget(projectRoot: string, docPath: string, source: string): string | null {
  const withoutSuffix = source.split(/[?#]/, 1)[0] ?? '';
  if (!withoutSuffix || /^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(withoutSuffix)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(withoutSuffix);
  } catch {
    return null;
  }
  try {
    return resolveInside(projectRoot, join(dirname(docPath), decoded));
  } catch {
    return null;
  }
}

function detectImportedFile(name: string, declaredMime: string): DetectedFile {
  const stored = detectStoredFile(name);
  return declaredMime ? { ...stored, mimeType: declaredMime } : stored;
}

function detectStoredFile(name: string): DetectedFile {
  const extension = extname(name).toLowerCase();
  const known = new Map<string, string>([
    ['.svg', 'image/svg+xml'],
    ['.png', 'image/png'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.gif', 'image/gif'],
    ['.webp', 'image/webp'],
    ['.avif', 'image/avif'],
    ['.pdf', 'application/pdf'],
    ['.txt', 'text/plain'],
    ['.csv', 'text/csv'],
    ['.json', 'application/json'],
    ['.zip', 'application/zip'],
  ]);
  const mimeType = known.get(extension) ?? 'application/octet-stream';
  const kind: AssetKind = mimeType.startsWith('image/') ? 'image' : 'attachment';
  const safeExtension = /^\.[a-z\d]{1,10}$/.test(extension) ? extension : '.bin';
  return { kind, mimeType, extension: safeExtension };
}

function sanitizeStem(name: string): string {
  const stem = basename(name.replace(/\\/g, '/'), extname(name))
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/[-.]+$/g, '')
    .replace(/^[-.]+/g, '')
    .slice(0, 48);
  return stem || 'asset';
}

async function allocateUniqueName(directory: string, stem: string, extension: string): Promise<string> {
  for (let index = 0; index < 10000; index += 1) {
    const suffix = index === 0 ? '' : `-${index + 1}`;
    const name = `${stem}${suffix}${extension}`;
    // Reserve it even before the first registration, including names that
    // become equivalent only after sanitizing the stem or extension.
    if (name.toLowerCase() === ARTIFACTS_FILE) continue;
    const candidate = join(directory, name);
    if (!(await pathExists(candidate))) return candidate;
  }
  throw new AssetError('WriteFailed', mainT('error.assetUniqueName', { name: stem }));
}

function markdownUrlFor(docPath: string, assetPath: string): string {
  const rel = relative(dirname(docPath), assetPath).split(sep).map(encodeURIComponent).join('/');
  return rel.startsWith('../') ? rel : `./${rel}`;
}

function resolveInside(root: string, relPath: string): string {
  const abs = normalize(resolve(root, relPath));
  if (abs !== root && !abs.startsWith(root + sep)) {
    throw new AssetError('InvalidPayload', mainT('error.assetPathOutsideProject', { path: relPath }));
  }
  return abs;
}

function toProjectPath(root: string, absolutePath: string): string {
  return relative(root, absolutePath).split(sep).join('/');
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`);
}

async function requireSafeDirectoryIfPresent(projectRoot: string, path: string): Promise<void> {
  const stat = await fs.lstat(path).catch(() => null);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
    throw new AssetError('InvalidPayload', mainT('error.assetDirectoryNotRegular', { path }));
  }
  if (stat) resolveInside(await fs.realpath(projectRoot), await fs.realpath(path));
}

function messageFor(prefix: string, error: unknown): string {
  return `${prefix}: ${error instanceof Error ? error.message : String(error)}`;
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.access(path);
    return true;
  } catch {
    return false;
  }
}
