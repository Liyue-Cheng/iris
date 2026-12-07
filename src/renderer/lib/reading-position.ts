/** All positions are in the editor model that produced them. Text offsets use
 * UTF-16 like ProseMirror and CodeMirror. Quotes stay inside a logical block. */
export interface ReadingBlock {
  from: number;
  kind: string;
  text: string;
}

export interface ReadingModel {
  version(): string;
  blockAt(pos: number): ReadingBlock | null;
  blocks(): Iterable<ReadingBlock>;
}

export interface ReadingPoint {
  pos: number;
  y: number;
  fraction?: number;
}

export interface ReadingAdapter {
  model(): ReadingModel;
  point(): ReadingPoint | null;
  measure(pos: number, fraction?: number): number | null;
  reveal(pos: number): void;
  /** Virtualized views can reach a scroll edge before its lines are drawn. */
  edgeRendered?(edge: 'start' | 'end'): boolean;
}

type Edge = 'start' | 'end' | null;

export interface ReadingSample {
  model: ReadingModel;
  point: ReadingPoint;
  edge: Edge;
}

interface ReadingQuote {
  kind: string;
  text: string;
  offset: number;
}

export interface ReadingPosition {
  version: string;
  point: ReadingPoint;
  edge: Edge;
  quote: ReadingQuote | null;
}

/** Two independently mixed words and the length keep the per-view version
 * small. Adapters memoize this fingerprint on the immutable model. */
export function readingVersion(text: string): string {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b, 33) ^ code;
  }
  return text.length + '/' + (a >>> 0) + '/' + (b >>> 0);
}

function quoteAt(model: ReadingModel, point: ReadingPoint): ReadingQuote | null {
  if (point.fraction !== undefined) return null;
  const block = model.blockAt(point.pos);
  if (!block) return null;
  const offset = point.pos - block.from;
  if (offset < 0 || offset > block.text.length) return null;

  // At most 32 code points on either side (central quote plus context).
  // Bound the UTF-16 slices first, so a very long source line stays cheap.
  const before = Array.from(block.text.slice(Math.max(0, offset - 64), offset)).slice(-32).join('');
  const after = Array.from(block.text.slice(offset, offset + 64)).slice(0, 32).join('');
  const text = before + after;
  if (Array.from(text.replace(/\s/gu, '')).length < 8) return null;
  return { kind: block.kind, text, offset: before.length };
}

function findUnique(model: ReadingModel, quote: ReadingQuote): number | null {
  let found: number | null = null;
  for (const block of model.blocks()) {
    if (block.kind !== quote.kind) continue;
    const index = block.text.indexOf(quote.text);
    if (index < 0) continue;
    // Include overlapping matches in the same line / paragraph.
    if (found !== null || block.text.indexOf(quote.text, index + 1) >= 0) return null;
    found = block.from + index + quote.offset;
  }
  return found;
}

/** Called when leaving, using the last live sample. No DOM reads, and no
 * full-document scans in the scroll handler. Only a bounded quote survives. */
export function saveReadingPosition({ model, point, edge }: ReadingSample): ReadingPosition {
  const quote = quoteAt(model, point);
  return {
    point, edge, version: model.version(),
    quote: quote && findUnique(model, quote) === point.pos ? quote : null,
  };
}

export function resolveReadingPosition(
  saved: ReadingPosition,
  model: ReadingModel,
): { point: ReadingPoint; edge: Edge } | null {
  if (saved.version === model.version()) return { point: saved.point, edge: saved.edge };
  if (!saved.quote) return null;
  const pos = findUnique(model, saved.quote);
  // A previously bottom-aligned reader keeps seeing the old passage when a
  // document grows. The end sentinel belongs only to the identical version.
  return pos === null ? null : { point: { pos, y: saved.point.y }, edge: null };
}
