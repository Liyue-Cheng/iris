/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginLensDocDrag, beginLensSectionDrag, droppableLensDrag, droppableSectionDrag,
  endLensDrag, hoverLensDropTarget, lensDropHoverKey, lensDropKey,
  releaseLensDragElement, subscribeLensDropHover,
} from './lens-drag';

const ws = '.iris/default';
const section = { workspacePath: ws, type: 'issue' as const, parentPath: '', name: 'a' };
const doc = { workspacePath: ws, type: 'issue' as const, sectionPath: 'a', path: `${ws}/issue/a/doc.md` };
let source: HTMLDivElement;
let target: HTMLDivElement;
let child: HTMLSpanElement;

beforeEach(() => {
  source = document.createElement('div');
  target = document.createElement('div');
  child = document.createElement('span');
  target.append(child);
  document.body.append(source, target);
});
afterEach(() => { endLensDrag(); document.body.replaceChildren(); });

function highlight(): void {
  beginLensSectionDrag(section, source);
  hoverLensDropTarget(lensDropKey(ws, 'issue', 'b', 'after'), target);
}

describe('lens drag lifecycle', () => {
  it('keeps document and section sources mutually exclusive in both directions', () => {
    highlight();
    beginLensDocDrag(doc, source);
    expect(lensDropHoverKey()).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toBeNull();
    expect(droppableLensDrag(ws, 'issue', 'b')).toEqual(doc);
    beginLensSectionDrag(section, source);
    expect(droppableLensDrag(ws, 'issue', 'b')).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toEqual(section);
  });

  it('keeps section reordering local and accepts same-type cross-workspace documents', () => {
    beginLensSectionDrag(section, source);
    expect(droppableSectionDrag(ws, 'issue', '', 'a')).toBeNull();
    expect(droppableSectionDrag('.iris/other', 'issue', '', 'b')).toBeNull();
    expect(droppableSectionDrag(ws, 'report', '', 'b')).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', 'a', 'b')).toBeNull();
    beginLensDocDrag(doc, source);
    expect(droppableLensDrag(ws, 'issue', 'a')).toBeNull();
    expect(droppableLensDrag(ws, 'report', 'b')).toBeNull();
    expect(droppableLensDrag('.iris/other', 'issue', 'a')).toEqual(doc);
    expect(droppableLensDrag('.iris/other', 'issue', 'b')).toEqual(doc);
    expect(droppableLensDrag(ws, 'issue', '')).toEqual(doc);
  });

  it('does not alias folder names with insertion slots', () => {
    expect(lensDropKey(ws, 'issue', 'b#before')).not.toBe(lensDropKey(ws, 'issue', 'b', 'before'));
    expect(lensDropKey('.iris/a|issue', 'issue', 'b')).not.toBe(lensDropKey('.iris/a', 'issue', 'issue|b'));
  });

  it('notifies only when the highlighted slot changes', () => {
    const cb = vi.fn();
    const unsubscribe = subscribeLensDropHover(cb);
    highlight();
    hoverLensDropTarget(lensDropKey(ws, 'issue', 'b', 'after'), target);
    expect(cb).toHaveBeenCalledTimes(1);
    endLensDrag();
    expect(cb).toHaveBeenCalledTimes(2);
    hoverLensDropTarget('invalid', target);
    expect(lensDropHoverKey()).toBeNull();
    expect(cb).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('preserves the indicator while crossing children inside the same target', () => {
    highlight();
    child.dispatchEvent(new MouseEvent('dragleave', { bubbles: true, relatedTarget: target }));
    expect(lensDropHoverKey()).not.toBeNull();
  });

  it('clears on leaving the window, and can accept the same drag on return', () => {
    highlight();
    child.dispatchEvent(new MouseEvent('dragleave', { bubbles: true, relatedTarget: null }));
    expect(lensDropHoverKey()).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toEqual(section);
    hoverLensDropTarget('returned', target);
    expect(lensDropHoverKey()).toBe('returned');
  });

  it('clears over non-targets even when they stop propagation', () => {
    highlight();
    source.addEventListener('dragover', (event) => event.stopPropagation());
    source.dispatchEvent(new Event('dragover', { bubbles: true }));
    expect(lensDropHoverKey()).toBeNull();
  });

  it('clears an unhandled dragover inside the previous target', () => {
    highlight();
    child.dispatchEvent(new Event('dragover', { bubbles: true }));
    expect(lensDropHoverKey()).toBeNull();
  });

  it.each(['dragend', 'dragstart'])('ends the previous gesture on %s even when propagation stops', (type) => {
    highlight();
    source.addEventListener(type, (event) => event.stopPropagation());
    source.dispatchEvent(new Event(type, { bubbles: true }));
    expect(lensDropHoverKey()).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toBeNull();
  });

  it('cancels on Escape and clears a blur without losing an ongoing OS drag', () => {
    highlight();
    window.dispatchEvent(new Event('blur'));
    expect(lensDropHoverKey()).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toEqual(section);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toBeNull();
  });

  it('lets a drop read its source before clearing, including stopped drops', async () => {
    highlight();
    let observed: unknown;
    target.addEventListener('drop', (event) => {
      event.stopPropagation();
      observed = droppableSectionDrag(ws, 'issue', '', 'b');
    });
    target.dispatchEvent(new Event('drop', { bubbles: true }));
    expect(observed).toEqual(section);
    await Promise.resolve();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toEqual(section);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(lensDropHoverKey()).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toBeNull();
  });

  it('does not let queued drop cleanup cancel a newer gesture', async () => {
    highlight();
    target.dispatchEvent(new Event('drop', { bubbles: true }));
    beginLensDocDrag(doc, source);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(droppableLensDrag(ws, 'issue', 'b')).toEqual(doc);
  });

  it('releases only the unmounted source or highlighted target', () => {
    highlight();
    releaseLensDragElement(child);
    expect(lensDropHoverKey()).not.toBeNull();
    releaseLensDragElement(target);
    expect(lensDropHoverKey()).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toEqual(section);
    releaseLensDragElement(source);
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toBeNull();
  });

  it('rejects a disconnected source even before React cleanup', () => {
    highlight();
    source.remove();
    target.dispatchEvent(new Event('dragover', { bubbles: true }));
    expect(lensDropHoverKey()).toBeNull();
    expect(droppableSectionDrag(ws, 'issue', '', 'b')).toBeNull();
  });
});
