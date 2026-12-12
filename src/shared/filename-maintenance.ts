import { slugify } from './markdown-utils';
import type { DocMove, DocType } from './types';

export type FilenameSkipReason = 'aligned' | 'live-session' | 'missing-title' | 'path-too-long' | 'shared-assets';
export interface FilenameProposal extends DocMove {
  title: string;
  reason?: FilenameSkipReason;
  fallback: boolean;
  conflict: boolean;
  references: number;
}
export interface FilenameReference {
  start: number;
  end: number;
  before: string;
  after: string;
  /** Source document(s) whose rename requires this reference edit. */
  owners: string[];
}
export interface FilenameReferenceFile {
  from: string;
  to: string;
  references: FilenameReference[];
}
export interface FilenamePreview {
  id: string;
  proposals: FilenameProposal[];
  files: FilenameReferenceFile[];
  unscanned: string[];
  git: 'clean' | 'dirty' | 'unavailable';
}
export interface FilenameApplyResult {
  moves: DocMove[];
  rewrittenFiles: number;
  rewrittenReferences: number;
  skipped: Array<{ path: string; reason: FilenameSkipReason | 'excluded' }>;
}

/** Portable on Windows as well as POSIX. Bound UTF-8 bytes, not only code units. */
export function filenameSlug(title: string, maxBytes = 160): { slug: string; fallback: boolean } {
  const raw = slugify(title).replace(/[\u0000-\u001f\u007f]/g, '').replace(/[. ]+$/g, '');
  let slug = '';
  for (const char of raw) {
    if (new TextEncoder().encode(slug + char).length > maxBytes) break;
    slug += char;
  }
  slug = slug.replace(/[. ]+$/g, '') || 'untitled';
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(slug)) slug = `_${slug}`;
  return { slug, fallback: raw !== slug || (slug === 'untitled' && title.trim() !== 'untitled') };
}

export function filenameBase(path: string, title: string, maxBytes?: number): { base: string; fallback: boolean } {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const prefix = /^\d{4}-\d{2}-\d{2}-/.exec(name)?.[0] ?? '';
  const { slug, fallback } = filenameSlug(title, maxBytes);
  return { base: prefix + slug, fallback };
}

export function isAlignedFilename(path: string, base: string): boolean {
  const stem = path.slice(path.lastIndexOf('/') + 1).replace(/\.(md|html?)$/i, '');
  if (stem === base) return true;
  if (!stem.startsWith(`${base}-`)) return false;
  return /^(?:[2-9]|[1-9]\d+)$/.test(stem.slice(base.length + 1));
}

export type StructureChange =
  | { kind: 'document'; path: string; sectionPath: string; targetWorkspace?: string | undefined }
  | { kind: 'rename'; workspacePath: string; type: DocType; sectionPath: string; newName: string }
  | { kind: 'lift'; workspacePath: string; type: DocType; sectionPath: string };

export interface StructurePreview {
  id: string;
  paths: Array<DocMove & { files: number; folders: number }>;
  moves: DocMove[];
  files: FilenameReferenceFile[];
  crossWorkspace: boolean;
  unscanned: string[];
}
