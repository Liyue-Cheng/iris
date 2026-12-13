import { promises as fs } from 'node:fs';
import { join, posix } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { AppError } from '@shared/app-error';
import { isDocType, isValidWorkspacePath, normalizeSectionPath, parentSectionPath, parseDocPath,
  sectionDirPath, isValidSectionSegment } from '@shared/layout';
import { isIrisDocFileName } from '@shared/html-doc';
import type { StructureChange, StructurePreview } from '@shared/filename-maintenance';
import { compareRankedSections, parseSectionOrder, renameInSectionOrder, sectionRanks,
  serializeSectionOrder, spliceIntoSectionOrder, SECTION_ORDER_FILE } from '@shared/section-order';
import { writeFileAtomic } from './atomic-write';
import { mainT } from './i18n';
import { mappedPath, rewriteFilenameReferences, type PathRename } from './filename-references';
import { previewFilenames, requireSnapshot, requireContent, companionPath, type FilenamePlan } from './filename-maintenance';
import { mkdirNoReplace, renameNoReplace, TargetExistsError } from './no-replace-rename';

interface Write { from: string; to: string; before: string; after: string | null }
export interface StructurePlan {
  snapshot: FilenamePlan;
  request: StructureChange;
  preview: StructurePreview;
  sectionPath: string;
  changes: PathRename[];
  writes: Write[];
}

function conflict(path: string): never {
  throw new AppError('project', 'WriteConflict', mainT('error.projectMoveExists', { path }) + ' ' + path);
}
function invalid(): never {
  throw new AppError('project', 'InvalidPayload', mainT('error.projectMovePayload'));
}
function missing(path: string): never {
  throw new AppError('project', 'WriteFailed', mainT('error.projectMoveMissing', { path }));
}
function documentPath(path: string): boolean {
  const doc = parseDocPath(path);
  return !!doc && isIrisDocFileName(doc.fileName) && normalizeSectionPath(doc.sectionPath) === doc.sectionPath;
}

export async function planStructure(root: string, request: StructureChange): Promise<StructurePlan> {
  const section = typeof request?.sectionPath === 'string' ? normalizeSectionPath(request.sectionPath) : null;
  if (section === null) invalid();
  const snapshot = await previewFilenames(root, new Set(), true);
  const { entries, sources } = snapshot;
  const changes: PathRename[] = [];
  const writes: Write[] = [];
  let sectionPath = section;
  const preview: StructurePreview = {
    id: randomUUID(), moves: [], paths: [], files: [], crossWorkspace: false, unscanned: snapshot.preview.unscanned,
  };
  const lowerPaths = new Map([...entries.keys()].map(p => [p.toLowerCase(), p]));
  // The entire stem is reserved, even if a document has no companion yet.
  function requireFreeStem(target: string): void {
    const stem = target.replace(/\.(md|html?|assets)$/i, '').toLowerCase();
    if (['.md', '.html', '.htm', '.assets'].some(ext => lowerPaths.has(stem + ext))) conflict(target);
  }
  const register = (from: string, to: string): void => {
    if (from !== to) changes.push({ from, to, owner: from });
  };

  if (request.kind === 'document') {
    const from = request.path.replace(/\\/g, '/');
    const doc = parseDocPath(from);
    if (!doc || !documentPath(from)) invalid();
    if (entries.get(from) !== 'file') missing(from);
    const workspace = request.targetWorkspace ?? doc.workspacePath;
    if (!isValidWorkspacePath(workspace) || entries.get(workspace) !== 'directory') invalid();
    preview.crossWorkspace = workspace !== doc.workspacePath;
    const to = sectionDirPath(workspace, doc.type, section) + '/' + doc.fileName;
    if (from !== to) {
      requireFreeStem(to);
      for (let dir = posix.dirname(to); dir !== '.'; dir = posix.dirname(dir)) {
        const occupied = lowerPaths.get(dir.toLowerCase());
        if (occupied && (occupied !== dir || entries.get(dir) !== 'directory')) conflict(dir);
      }
      register(from, to);
      const assets = lowerPaths.get(companionPath(from).toLowerCase());
      if (assets) {
        if (entries.get(assets) !== 'directory' || [...entries.keys()].some(other => other !== from &&
          documentPath(other) && companionPath(other).toLowerCase() === assets.toLowerCase())) conflict(assets);
        register(assets, companionPath(to));
      }
    }
  } else {
    const { workspacePath, type } = request;
    if (!section || !isValidWorkspacePath(workspacePath) || !isDocType(type)) invalid();
    const from = sectionDirPath(workspacePath, type, section);
    if (entries.get(from) !== 'directory') missing(from);
    const parent = posix.dirname(from);
    const leaf = posix.basename(from);
    const order = sources.find(s => s.path === parent + '/' + SECTION_ORDER_FILE);
    const names = parseSectionOrder(order?.raw ?? '');
    let updated: string[];
    if (request.kind === 'rename') {
      const name = normalizeSectionPath(request.newName);
      if (!name || name.includes('/')) invalid();
      sectionPath = [parentSectionPath(section), name].filter(Boolean).join('/');
      const to = parent + '/' + name;
      const occupied = lowerPaths.get(to.toLowerCase());
      if (occupied && occupied !== from) conflict(to);
      register(from, to);
      updated = renameInSectionOrder(names, leaf, name);
    } else if (request.kind === 'lift') {
      sectionPath = parentSectionPath(section);
      const ownOrder = sources.find(s => s.path === from + '/' + SECTION_ORDER_FILE);
      if (ownOrder) writes.push({ from: ownOrder.path, to: ownOrder.path, before: ownOrder.raw, after: null });
      const ranks = sectionRanks(parseSectionOrder(ownOrder?.raw ?? ''));
      const children: Array<{ name: string; rank: number | null }> = [];
      for (const [path, kind] of entries) {
        if (posix.dirname(path) !== from || path === ownOrder?.path) continue;
        const name = posix.basename(path);
        const to = parent + '/' + name;
        if (lowerPaths.has(to.toLowerCase())) conflict(to);
        if (documentPath(path) || name.toLowerCase().endsWith('.assets')) requireFreeStem(to);
        if (kind === 'directory' && isValidSectionSegment(name)) children.push({ name, rank: ranks.get(name) ?? null });
      }
      register(from, parent);
      updated = spliceIntoSectionOrder(names, leaf, children.sort(compareRankedSections).map(c => c.name));
    } else invalid();
    if (order && names.join('\n') !== updated.join('\n')) {
      const after = updated.length ? serializeSectionOrder(updated) : null;
      writes.push({ from: order.path, to: order.path, before: order.raw, after });
    }
  }
  for (const order of writes) {
    preview.files.push({ from: order.from, to: order.to, references: [{
      start: 0, end: order.before.length, before: order.before, after: order.after ?? '', owners: [order.from],
    }] });
  }
  const plan = { snapshot, request, preview, changes, writes, sectionPath };
  if (!changes.length) return plan;
  for (const { from, to } of changes) {
    let files = 0, folders = 0;
    for (const [path, kind] of entries) {
      if (path !== from && !path.startsWith(from + '/')) continue;
      if (kind === 'directory') folders++;
      else if (kind === 'file') files++;
      else conflict(path);
      if (kind === 'file' && documentPath(path)) preview.moves.push({ from: path, to: to + path.slice(from.length) });
    }
    preview.paths.push({ from, to, files, folders });
  }
  let started = performance.now();
  for (const source of sources) {
    if (posix.basename(source.path) === SECTION_ORDER_FILE) continue;
    const { content, references } = rewriteFilenameReferences(
      source.raw, source.path, changes, { structuredOnly: true },
    );
    if (references.length) {
      const to = mappedPath(source.path, changes).path;
      writes.push({ from: source.path, to, before: source.raw, after: content });
      preview.files.push({ from: source.path, to, references });
    }
    if (performance.now() - started > 8) { await yieldTurn(); started = performance.now(); }
  }
  return plan;
}

/** Caller holds the project lock. Journal every successful step so a failed
 * reference edit cannot leave a successful-looking partial document move. */
export async function applyStructure(plan: StructurePlan): Promise<void> {
  const { snapshot: { root, sources, entries }, changes, writes } = plan;
  if (!changes.length) return;
  await requireSnapshot(root, entries, sources);
  const expected = new Map(entries);
  const undo: Array<{ path: string; run: () => Promise<unknown> }> = [];
  const change = changes[0]!;
  const caseOnly = change.from.toLowerCase() === change.to.toLowerCase();
  const deleted = new Set(writes.filter(w => w.after === null).map(w => w.from));
  const moved = [...entries].flatMap(([from, kind]) => {
    const mapped = mappedPath(from, changes);
    if (!mapped.owner || deleted.has(from)) return [];
    return [{ from, to: mapped.path, kind }];
  });
  for (const { from } of moved) expected.delete(from);
  const ensureDirectory = async (path: string): Promise<void> => {
    if (path === '.' || expected.get(path) === 'directory') return;
    await ensureDirectory(posix.dirname(path));
    await mkdirNoReplace(join(root, path));
    undo.push({ path, run: () => fs.rmdir(join(root, path)) });
    expected.set(path, 'directory');
  };
  try {
    for (const write of writes.filter(w => w.after === null)) {
      const file = join(root, write.from);
      await requireContent(root, write.from, write.before);
      await fs.unlink(file);
      expected.delete(write.from);
      undo.push({ path: write.from, run: () => fs.writeFile(file, write.before, { flag: 'wx' }) });
    }
    // Watched directories cannot always be renamed on Windows. The same
    // per-entry journal covers both legs of a case-only rename.
    const transfer = async (items: typeof moved): Promise<void> => {
      const folders = items.filter(p => p.kind === 'directory').sort((a, b) => a.from.length - b.from.length);
      for (const { to } of folders) await ensureDirectory(to);
      for (const { from, to, kind } of items) {
        if (kind !== 'file') continue;
        await ensureDirectory(posix.dirname(to));
        await renameNoReplace(join(root, from), join(root, to));
        expected.set(to, kind);
        undo.push({ path: to, run: () => renameNoReplace(join(root, to), join(root, from)) });
      }
      for (const { from } of folders.reverse()) {
        await fs.rmdir(join(root, from));
        undo.push({ path: from, run: () => mkdirNoReplace(join(root, from)) });
      }
    };
    if (caseOnly) {
      const hop = change.from + '.rename-' + randomUUID();
      const staged = moved.map(item => ({ ...item, to: hop + item.from.slice(change.from.length) }));
      await transfer(staged);
      for (const item of staged) expected.delete(item.to);
      await transfer(moved.map((item, i) => ({ ...item, from: staged[i]!.to })));
    } else await transfer(moved);
    for (const { to, before, after } of writes) {
      if (after === null) continue;
      const file = join(root, to);
      await writeFileAtomic(file, after, { validateBeforeReplace: () => requireContent(root, to, before) });
      undo.push({ path: to, run: () => writeFileAtomic(file, before, {
        validateBeforeReplace: () => requireContent(root, to, after),
      }) });
    }
    const updated = new Map(writes.map(w => [w.from, w.after]));
    await requireSnapshot(root, expected, sources.filter(s => !deleted.has(s.path)).map(s => ({
      ...s, path: mappedPath(s.path, changes).path, raw: updated.get(s.path) ?? s.raw,
    })));
  } catch (error) {
    const failures: string[] = [];
    for (const op of undo.reverse()) {
      try { await op.run(); } catch { failures.push(op.path); }
    }
    if (failures.length) throw new Error(mainT('maintenance.rollbackIncomplete') + ' ' + failures.join(', '), { cause: error });
    if (error instanceof TargetExistsError) conflict(error.target);
    throw error;
  }
}
