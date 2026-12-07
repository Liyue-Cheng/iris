import type { Text } from '@codemirror/state';
import { EditorView as CodeMirrorView } from '@codemirror/view';
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import type { EditorView as ProseView } from '@milkdown/kit/prose/view';
import {
  readingVersion,
  type ReadingAdapter,
  type ReadingBlock,
  type ReadingModel,
  type ReadingPoint,
} from './reading-position';

function cachedModel<Doc>(current: () => Doc, create: (doc: Doc) => ReadingModel) {
  let previous: Doc;
  let model: ReadingModel | undefined;
  return () => {
    const doc = current();
    if (!model || doc !== previous) {
      previous = doc;
      model = create(doc);
    }
    return model;
  };
}

export function sourceReadingModel(doc: Text): ReadingModel {
  const lineBlock = (line: { from: number; text: string }): ReadingBlock =>
    ({ from: line.from, text: line.text, kind: 'line' });
  let version: string | undefined;
  return {
    version: () => version ??= readingVersion(doc.toString()),
    blockAt(pos) {
      return pos >= 0 && pos <= doc.length ? lineBlock(doc.lineAt(pos)) : null;
    },
    *blocks() {
      let from = 0;
      for (const text of doc.iterLines()) {
        yield lineBlock({ from, text });
        from += text.length + 1;
      }
    },
  };
}

/** Keep marked text contiguous; split around embedded objects so every UTF-16
 * offset in a quote maps to the corresponding ProseMirror position. */
function* textRuns(node: ProseNode, from: number): Iterable<ReadingBlock> {
  let start = from;
  let text = '';
  let offset = from;
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (child.isText) {
      text += child.text ?? '';
    } else {
      if (text) yield { kind: node.type.name, from: start, text };
      text = '';
      start = offset + child.nodeSize;
    }
    offset += child.nodeSize;
  }
  if (text || node.childCount === 0) yield { kind: node.type.name, from: start, text };
}

function* proseBlocks(node: ProseNode, from: number): Iterable<ReadingBlock> {
  if (node.isTextblock) {
    yield* textRuns(node, from);
    return;
  }
  let offset = from;
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    if (!child.isLeaf) yield* proseBlocks(child, offset + 1);
    offset += child.nodeSize;
  }
}

export function proseReadingModel(doc: ProseNode): ReadingModel {
  let version: string | undefined;
  return {
    // Marks, attributes and block nesting can change the position/geometry
    // even when a document's plain text is identical.
    version: () => version ??= readingVersion(JSON.stringify(doc.toJSON())),
    blockAt(pos) {
      if (pos < 0 || pos > doc.content.size) return null;
      const at = doc.resolve(pos);
      if (!at.parent.isTextblock) return null;
      for (const block of textRuns(at.parent, at.start())) {
        if (pos >= block.from && pos <= block.from + block.text.length) return block;
      }
      return null;
    },
    blocks: () => proseBlocks(doc, 0),
  };
}

/** Probe in the first column of text. Gaps between paragraphs or around
 * widgets can map to the preceding line; continue down to visible content. */
function viewportPoint(
  scroller: HTMLElement,
  content: HTMLElement,
  probe: (x: number, y: number, top: number, bottom: number) => ReturnType<ReadingAdapter['point']>,
  isBlank?: (point: ReadingPoint) => boolean,
): ReturnType<ReadingAdapter['point']> {
  const box = scroller.getBoundingClientRect();
  const body = content.getBoundingClientRect();
  const top = box.top + scroller.clientTop;
  const bottom = top + scroller.clientHeight;
  const padding = parseFloat(getComputedStyle(content).paddingLeft) || 0;
  const x = Math.min(box.right - 1, Math.max(box.left, body.left + padding) + 2);
  let firstBlank: ReadingPoint | null = null;
  for (let y = Math.max(top, body.top) + 1; y < Math.min(bottom, body.bottom); y += 12) {
    const point = probe(x, y, top, bottom);
    if (!point) continue;
    if (!isBlank?.(point)) return point;
    // A screenful of empty lines still has a position in the same version.
    firstBlank ??= point;
  }
  return firstBlank;
}

export function sourceReadingAdapter(view: CodeMirrorView): ReadingAdapter {
  const model = cachedModel(() => view.state.doc, sourceReadingModel);
  const scroller = view.scrollDOM;
  return {
    model,
    point: () => viewportPoint(scroller, view.contentDOM, (x, y, top, bottom) => {
      const pos = view.posAtCoords({ x, y });
      if (pos === null) return null;
      const rect = view.coordsAtPos(pos, 1);
      return rect && rect.bottom > top && rect.top < bottom ? { pos, y: rect.top - top } : null;
    }, ({ pos }) => !/\S/u.test(view.state.doc.lineAt(pos).text)),
    measure(pos) {
      const rect = view.coordsAtPos(pos, 1);
      return rect ? rect.top - scroller.getBoundingClientRect().top - scroller.clientTop : null;
    },
    edgeRendered(edge) {
      // A freshly scrolled CM viewport may still consist of a block gap.
      // Flush its queued measure and check the actual boundary line.
      view.requestMeasure();
      const start = edge === 'start';
      const rect = view.coordsAtPos(start ? 0 : view.state.doc.length, start ? 1 : -1);
      const top = scroller.getBoundingClientRect().top + scroller.clientTop;
      return rect !== null && rect.bottom > top && rect.top < top + scroller.clientHeight;
    },
    reveal(pos) {
      view.dispatch({ effects: CodeMirrorView.scrollIntoView(pos, { y: 'start', yMargin: 0 }) });
    },
  };
}

/** Crepe renders code, Mermaid and display math through an opaque code-block
 * NodeView. Its DOM coordinates describe the widget, not PM text offsets. */
function objectBounds(view: ProseView, pos: number): DOMRect | null {
  if (pos < 0 || pos >= view.state.doc.content.size) return null;
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.isText || (!node.isAtom && !node.type.spec.code)) return null;
  const dom = view.nodeDOM(pos);
  return dom instanceof Element ? dom.getBoundingClientRect() : null;
}

export function proseReadingAdapter(view: ProseView, scroller: HTMLElement): ReadingAdapter {
  const model = cachedModel(() => view.state.doc, proseReadingModel);
  return {
    model,
    point: () => viewportPoint(scroller, view.dom, (x, y, top, bottom) => {
      const hit = view.posAtCoords({ left: x, top: y });
      if (!hit) return null;
      const bounds = objectBounds(view, hit.inside);
      if (bounds && bounds.height > 0 && bounds.bottom > top && bounds.top < bottom) {
        const visible = Math.max(top, bounds.top);
        return { pos: hit.inside, y: visible - top, fraction: (visible - bounds.top) / bounds.height };
      }
      if (!view.state.doc.resolve(hit.pos).parent.isTextblock) return null;
      const rect = view.coordsAtPos(hit.pos, 1);
      return rect.bottom > top && rect.top < bottom ? { pos: hit.pos, y: rect.top - top } : null;
    }),
    measure(pos, fraction) {
      const top = scroller.getBoundingClientRect().top + scroller.clientTop;
      if (fraction !== undefined) {
        const rect = objectBounds(view, pos);
        return rect && rect.height > 0 ? rect.top + rect.height * fraction - top : null;
      }
      return view.coordsAtPos(pos, 1).top - top;
    },
    // The outer ProseMirror document is not virtualized.
    reveal() {},
  };
}
