import { promises as fs } from 'node:fs';
import { join, posix } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { IRIS_DIR, parseDocPath } from '@shared/layout';
import { isIrisDocFileName, readHtmlDocMetadata } from '@shared/html-doc';
import {
  filenameBase, isAlignedFilename,
  type FilenamePreview, type FilenameProposal, type FilenameApplyResult,
} from '@shared/filename-maintenance';
import { parseFrontmatter } from './iris-scanner';
import { readDocumentText } from './document-read';
import { writeFileAtomic } from './atomic-write';
import { renameNoReplace, mkdirNoReplace } from './no-replace-rename';
import { mappedPath, rewriteFilenameReferences, type PathRename } from './filename-references';

interface SourceFile { path: string; raw: string; associationBase: string | undefined }
export interface FilenamePlan {
  root: string;
  preview: FilenamePreview;
  sources: SourceFile[];
  companions: Set<string>;
}

export const companionPath = (path: string): string => path.replace(/\.(md|html?)$/i, '.assets');
const key = (path: string): string => path.toLowerCase();
function existingCompanion(path: string, companions: ReadonlySet<string>): string | undefined {
  const expected = companionPath(path);
  return companions.has(expected) ? expected : process.platform === 'win32'
    ? [...companions].find((candidate) => key(candidate) === key(expected)) : undefined;
}

/** All old names remain reserved. Unchecking a row cannot invalidate any
 * other row, and cycles/swaps never require temporary document identities. */
export function planFilenames(
  docs: Array<{ path: string; title: string }>, occupied: readonly string[],
  live: ReadonlySet<string>, rootLength = 0,
): FilenameProposal[] {
  const taken = new Set(occupied.map(key));
  const owners = new Map<string, number>();
  for (const doc of docs) {
    const companion = key(companionPath(doc.path));
    owners.set(companion, (owners.get(companion) ?? 0) + 1);
  }
  return [...docs].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).map(({ path, title }) => {
    const dir = posix.dirname(path);
    const extension = posix.extname(path);
    const limit = Math.min(160, 240 - rootLength - dir.length - 32);
    const { base, fallback } = filenameBase(path, title, Math.max(16, limit));
    const proposal: FilenameProposal = { from: path, to: path, title, fallback, conflict: false, references: 0 };
    if (!title.trim()) return { ...proposal, reason: 'missing-title' };
    if (isAlignedFilename(path, base)) return { ...proposal, reason: 'aligned' };
    if (live.has(path)) return { ...proposal, reason: 'live-session' };
    if (taken.has(key(companionPath(path))) && (owners.get(key(companionPath(path))) ?? 0) > 1) {
      return { ...proposal, reason: 'shared-assets' };
    }
    if (limit < 16) return { ...proposal, reason: 'path-too-long' };
    let stem = base;
    for (let n = 2; ['.md', '.html', '.htm', '.assets'].some((ext) => taken.has(key(`${dir}/${stem}${ext}`))); n++) {
      stem = `${base}-${n}`;
      proposal.conflict = true;
    }
    proposal.to = `${dir}/${stem}${extension}`;
    const sourceAssets = companionPath(path);
    const targetAssets = companionPath(proposal.to);
    if (rootLength + proposal.to.length + 1 > 240 || occupied.some((entry) =>
      entry.startsWith(`${sourceAssets}/`) && rootLength + targetAssets.length + entry.length - sourceAssets.length + 1 > 240)) {
      return { ...proposal, to: path, reason: 'path-too-long' };
    }
    for (const ext of ['.md', '.html', '.htm', '.assets']) taken.add(key(`${dir}/${stem}${ext}`));
    return proposal;
  });
}

function mappings(proposals: readonly FilenameProposal[], companions: ReadonlySet<string>): PathRename[] {
  return proposals.flatMap((p) => {
    const companion = existingCompanion(p.from, companions);
    return [
      { from: p.from, to: p.to, owner: p.from },
      ...(companion ? [{ from: companion, to: companionPath(p.to), owner: p.from }] : []),
    ];
  });
}

export async function filenameSelectionPreview(plan: FilenamePlan, selected: readonly string[]): Promise<FilenamePreview> {
  const paths = new Set(selected);
  const moves = mappings(plan.preview.proposals.filter((p) => !p.reason && paths.has(p.from)), plan.companions);
  const files: FilenamePreview['files'] = [];
  // Electron's browser process also services native input/cursor updates.
  // Give it a turn before parsing and between document batches. One document
  // is still parsed synchronously; this bounds batches, not a single large file.
  await yieldToEventLoop();
  let sliceStarted = performance.now();
  for (const source of plan.sources) {
    const { references } = rewriteFilenameReferences(source.raw, source.path, moves, source.associationBase, plan.root);
    if (references.length) files.push({ from: source.path, to: mappedPath(source.path, moves).path, references });
    if (performance.now() - sliceStarted >= 8) {
      await yieldToEventLoop();
      sliceStarted = performance.now();
    }
  }
  return { ...plan.preview, files, proposals: plan.preview.proposals.map((p) => ({ ...p,
    references: files.reduce((n, file) => n + file.references.filter((r) => r.owners.includes(p.from)).length, 0),
  })) };
}

export async function previewFilenames(root: string, live: ReadonlySet<string>): Promise<FilenamePlan> {
  const entries: string[] = [];
  const files: string[] = [];
  const unscanned: string[] = [];
  const companions = new Set<string>();
  async function walk(dir: string): Promise<void> {
    for (const item of await fs.readdir(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${item.name}`;
      entries.push(path);
      if (entries.length > 100_000) throw new Error('Filename preview exceeds 100,000 entries.');
      if (item.isSymbolicLink()) { unscanned.push(path); continue; }
      if (item.isDirectory()) {
        if (item.name.toLowerCase().endsWith('.assets')) companions.add(path);
        await walk(path);
      } else if (item.isFile()) files.push(path);
    }
  }
  await walk(IRIS_DIR);
  const sources: SourceFile[] = [];
  const docs: Array<{ path: string; title: string }> = [];
  let bytes = 0;
  for (const path of files.sort()) {
    const parts = path.split('/');
    const inAssets = parts.some((part) => part.toLowerCase().endsWith('.assets'));
    const hiddenSection = parts.slice(3, -1).some((part) => part.startsWith('.'));
    const doc = !inAssets && !hiddenSection && parseDocPath(path) && isIrisDocFileName(path);
    const workspaceList = parts.length === 3 && parts[2] === 'external.txt';
    const docList = posix.basename(path) === 'links.txt' && posix.dirname(path).toLowerCase().endsWith('.assets');
    const supportedResource = inAssets && /\.(md|html?|svg|css)$/i.test(path);
    if (!doc && !workspaceList && !docList && !supportedResource) {
      // Binary assets need no textual rewrite. Surface other resource formats
      // explicitly instead of claiming to understand JS/JSON/PDF references.
      if (inAssets && !/\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|mp[34]|wav|ogg|webm|zip|gz)$/i.test(path)) unscanned.push(path);
      continue;
    }
    const raw = await readDocumentText(join(root, path));
    bytes += Buffer.byteLength(raw);
    if (bytes > 64 * 1024 * 1024) throw new Error('Filename preview exceeds 64 MiB of text.');
    const associationBase = workspaceList ? posix.dirname(path) : docList ? posix.dirname(posix.dirname(path)) : undefined;
    sources.push({ path, raw, associationBase });
    if (doc) {
      const title = /\.md$/i.test(path) ? parseFrontmatter(raw).frontmatter?.title : readHtmlDocMetadata(raw)?.title;
      docs.push({ path, title: typeof title === 'string' ? title : '' });
    }
  }
  const proposals = planFilenames(docs, entries, live, root.length);
  const plan: FilenamePlan = {
    root, sources, companions,
    preview: { id: randomUUID(), proposals, files: [], unscanned, git: 'unavailable' },
  };
  // Opening and refreshing the dialog must service native input too, not just
  // subsequent checkbox changes. Keep all preview parsing on the same path.
  plan.preview = await filenameSelectionPreview(plan, proposals.filter((p) => !p.reason).map((p) => p.from));
  return plan;
}

/** Caller holds the existing project structure lock. Apply only server-owned
 * preview targets; the renderer supplies IDs/selection, never arbitrary paths. */
export async function applyFilenames(
  plan: FilenamePlan, selected: readonly string[], live: ReadonlySet<string>,
  moveDirectory: (from: string, to: string) => Promise<void> = fs.rename,
): Promise<FilenameApplyResult> {
  const selection = new Set(selected);
  const chosen = plan.preview.proposals.filter((p) => !p.reason && selection.has(p.from) && !live.has(p.from));
  const moves = mappings(chosen, plan.companions);
  const writes = plan.sources.flatMap((source) => {
    const rewritten = rewriteFilenameReferences(source.raw, source.path, moves, source.associationBase, plan.root);
    return rewritten.references.length ? [{ ...source, ...rewritten, target: mappedPath(source.path, moves).path }] : [];
  });
  // Cheap stale-preview rejection: a refreshed preview is preferable to writing
  // old content. User still owns the timing of other editors/agents.
  const touched = new Set([...chosen.map((p) => p.from), ...writes.map((w) => w.path)]);
  for (const source of plan.sources) {
    if (touched.has(source.path) && await readDocumentText(join(plan.root, source.path)) !== source.raw) {
      throw new Error(`Preview changed; refresh before applying: ${source.path}`);
    }
  }
  for (const move of chosen) {
    const stem = move.to.replace(/\.(md|html?)$/i, '');
    for (const ext of ['.md', '.html', '.htm', '.assets']) {
      try {
        await fs.lstat(join(plan.root, stem + ext));
        throw new Error(`Preview target is occupied; refresh: ${stem + ext}`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
  }
  const undo: Array<() => Promise<void>> = [];
  try {
    for (const move of chosen) {
      const from = join(plan.root, move.from);
      const to = join(plan.root, move.to);
      await renameNoReplace(from, to);
      undo.push(async () => { await renameNoReplace(to, from); });
      const assetsFrom = existingCompanion(move.from, plan.companions);
      if (assetsFrom) {
        const source = join(plan.root, assetsFrom);
        const target = join(plan.root, companionPath(move.to));
        await mkdirNoReplace(target);
        // Register recovery before the fallback can move individual children.
        // On Windows the original directory may still exist after a partial move.
        undo.push(async () => {
          const children = await fs.readdir(target);
          if (!children.length) {
            try { await fs.access(source); await fs.rmdir(target); return; }
            catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
          }
          await moveDirectory(target, source);
        });
        await moveDirectory(source, target);
      }
    }
    for (const write of writes) {
      const absolute = join(plan.root, write.target);
      await writeFileAtomic(absolute, write.content);
      undo.push(() => writeFileAtomic(absolute, write.raw));
    }
    // Verify the supported reference surface and the new document identities.
    for (const source of plan.sources) {
      const target = mappedPath(source.path, moves).path;
      const actual = await readDocumentText(join(plan.root, target));
      const base = source.associationBase === undefined ? undefined : mappedPath(source.associationBase, moves).path;
      if (rewriteFilenameReferences(actual, target, moves, base, plan.root).references.length) {
        throw new Error(`Reference verification failed: ${target}`);
      }
    }
    for (const move of chosen) await fs.access(join(plan.root, move.to));
  } catch (error) {
    const failures: unknown[] = [];
    for (const rollback of undo.reverse()) {
      try { await rollback(); } catch (err) { failures.push(err); }
    }
    if (failures.length) throw new AggregateError([error, ...failures], 'Filename maintenance failed; rollback was incomplete. Check the affected files.');
    throw error;
  }
  return {
    moves: chosen.map(({ from, to }) => ({ from, to })),
    rewrittenFiles: writes.length,
    rewrittenReferences: writes.reduce((n, file) => n + file.references.length, 0),
    skipped: plan.preview.proposals.filter((p) => !chosen.includes(p)).map((p) => ({
      path: p.from, reason: p.reason ?? (live.has(p.from) ? 'live-session' : 'excluded'),
    })),
  };
}
