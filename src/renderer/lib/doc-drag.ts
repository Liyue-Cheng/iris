/**
 * Drag-a-doc-into-the-terminal support. Drag sources (lens tree rows,
 * collection list rows) stamp the doc path under a custom MIME type;
 * TerminalView's drop handler reads the file and pastes a metadata
 * header plus the full text through the single paste path.
 *
 * text/plain carries the bare path as well, so dragging a row into an
 * external editor or terminal still yields something meaningful.
 */
import type { DocContent } from '@shared/types';

export const IRIS_DOC_MIME = 'application/x-iris-doc';
export const IRIS_QUICK_ACCESS_PATH_MIME = 'application/x-iris-quick-access-path';

export interface EditorDropPoint {
  x: number;
  y: number;
}

export interface EditorAdapter {
  focus(): void;
  insertTextAtPoint(text: string, point: EditorDropPoint): boolean;
}

export interface EditorPathDrop {
  source: 'iris-document' | 'iris-quick-access' | 'system-file';
  paths: string[];
}

export type FilePathResolver = (file: File) => string;
export type EditorPathDropResult =
  | 'ignored'
  | 'no-editor'
  | 'path-unavailable'
  | 'insert-failed'
  | 'inserted';

export interface DropRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Where a drop outside the editable box should land instead. */
export type DropFallback =
  | { kind: 'start' }
  | { kind: 'end' }
  | { kind: 'point'; point: EditorDropPoint };

/**
 * The drop zone (whole editor pane) is larger than the editable box: the
 * WYSIWYG column is width-capped and centered, and only as tall as its
 * content. Map a point outside that box to a sensible target — above it →
 * document start, below it → document end, beside it → the same row,
 * clamped 1px inside the box.
 */
export function resolveDropFallback(point: EditorDropPoint, rect: DropRect): DropFallback {
  if (point.y < rect.top) return { kind: 'start' };
  if (point.y >= rect.bottom) return { kind: 'end' };
  const min = rect.left + 1;
  const max = rect.right - 1;
  const x = min <= max ? Math.min(Math.max(point.x, min), max) : (rect.left + rect.right) / 2;
  return { kind: 'point', point: { x, y: point.y } };
}

export interface EditorPathDropEvent {
  dataTransfer: DataTransfer;
  clientX: number;
  clientY: number;
  preventDefault(): void;
}

/** Inline-snapshot cap; bigger docs paste a pointer instead (32 KiB — the
 *  same default ceiling Codex applies to AGENTS.md). */
export const DOC_PASTE_MAX_BYTES = 32 * 1024;

export function setDocDragData(dt: DataTransfer, docPath: string): void {
  dt.setData(IRIS_DOC_MIME, docPath);
  dt.setData('text/plain', docPath);
  dt.effectAllowed = 'copy';
}

export function setQuickAccessPathDragData(dt: DataTransfer, absolutePath: string): void {
  dt.setData(IRIS_QUICK_ACCESS_PATH_MIME, absolutePath);
  dt.setData('text/plain', absolutePath);
  dt.effectAllowed = 'copy';
}

export function isQuickAccessPathDrag(dt: DataTransfer): boolean {
  return dt.types.includes(IRIS_QUICK_ACCESS_PATH_MIME);
}

export function getQuickAccessDragPath(dt: DataTransfer): string | null {
  return dt.getData(IRIS_QUICK_ACCESS_PATH_MIME) || null;
}

export function isDocDrag(dt: DataTransfer): boolean {
  return dt.types.includes(IRIS_DOC_MIME);
}

export function getDocDragPath(dt: DataTransfer): string | null {
  return dt.getData(IRIS_DOC_MIME) || null;
}

export function isEditorPathDrag(dt: DataTransfer): boolean {
  return isQuickAccessPathDrag(dt) || isDocDrag(dt) || dt.types.includes('Files') || dt.files.length > 0;
}

export function resolveSystemFilePaths(
  files: FileList | readonly File[],
  resolvePath: FilePathResolver,
): string[] {
  return Array.from(files).flatMap((file) => {
    try {
      const path = resolvePath(file);
      return path.length > 0 ? [path] : [];
    } catch {
      return [];
    }
  });
}

/** Resolve only privileged path-bearing drags. Ordinary text/URL and editor
 * internal drags deliberately return null and keep their native behavior. */
export function resolveEditorPathDrop(
  dt: DataTransfer,
  resolvePath: FilePathResolver,
): EditorPathDrop | null {
  if (isQuickAccessPathDrag(dt)) {
    const path = getQuickAccessDragPath(dt);
    return { source: 'iris-quick-access', paths: path ? [path] : [] };
  }
  if (isDocDrag(dt)) {
    const path = getDocDragPath(dt);
    return { source: 'iris-document', paths: path ? [path] : [] };
  }
  if (dt.types.includes('Files') || dt.files.length > 0) {
    return {
      source: 'system-file',
      paths: resolveSystemFilePaths(dt.files, resolvePath),
    };
  }
  return null;
}

export function formatDroppedPaths(paths: readonly string[]): string {
  return paths.join('\n');
}

/** Cancel the editor's default file semantics without stopping propagation.
 * The original drop must still reach Milkdown/CodeMirror lifecycle observers
 * so their hover indicators can clear. */
export function governEditorPathDrop(
  event: EditorPathDropEvent,
  resolvePath: FilePathResolver,
  adapter: EditorAdapter | null,
): EditorPathDropResult {
  const drop = resolveEditorPathDrop(event.dataTransfer, resolvePath);
  if (!drop) return 'ignored';

  // Always cancel: an uncancelled file drop would make Electron navigate to it.
  event.preventDefault();
  // No mounted editor (Crepe still creating, HTML preview loading/failed):
  // dragover already advertised 'none', so this is a silent no-op.
  if (!adapter) return 'no-editor';
  if (drop.paths.length === 0) return 'path-unavailable';

  try {
    return adapter.insertTextAtPoint(formatDroppedPaths(drop.paths), {
      x: event.clientX,
      y: event.clientY,
    })
      ? 'inserted'
      : 'insert-failed';
  } catch {
    return 'insert-failed';
  }
}

const TYPED_FOLDERS = ['status', 'issue', 'report', 'misc'];

/** Canonical English agent context; independent from the UI locale. */
function describePath(path: string): string {
  const segments = path.split('/');
  for (let i = segments.length - 2; i >= 0; i--) {
    const seg = segments[i];
    if (seg !== undefined && TYPED_FOLDERS.includes(seg)) {
      const workspace = segments.slice(0, i).join('/') || '.';
      return `type ${seg}, workspace ${workspace}`;
    }
  }
  return 'unknown type';
}

/**
 * Metadata header + snapshot. The "写回以盘上文件为准" line keeps the
 * pasted copy from being treated as current truth — files are the
 * contract, a paste is a point-in-time snapshot.
 */
export function composeDocPasteBlock(doc: DocContent): string {
  const status =
    typeof doc.frontmatter?.['status'] === 'string'
      ? `, status: ${doc.frontmatter['status']}`
      : '';
  const header = `[Iris] Document snapshot: ${doc.path} (${describePath(doc.path)}${status})`;
  // ESC stripped wholesale: a markdown doc has no business carrying
  // control bytes, and a literal \x1b[201~ inside the body would break
  // out of the bracketed-paste wrap (paste injection).
  const text = doc.raw.replace(/\x1b/g, '');
  if (new TextEncoder().encode(text).length > DOC_PASTE_MAX_BYTES) {
    return `${header}\nThe document exceeds 32 KiB, so the snapshot was not inlined. Read the file directly.\n`;
  }
  return `${header}\nThe following is a point-in-time snapshot. Treat the file on disk as authoritative when writing back.\n${text}\n`;
}
