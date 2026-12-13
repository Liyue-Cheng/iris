import type { DocType } from '@shared/types';
import type { SectionDropSide } from '@shared/section-order';

export interface LensDocDrag {
  path: string;
  workspacePath: string;
  type: DocType;
  sectionPath: string;
}

export interface LensSectionDrag {
  workspacePath: string;
  type: DocType;
  parentPath: string;
  name: string;
}

type LensDrag = { kind: 'doc'; value: LensDocDrag } | { kind: 'section'; value: LensSectionDrag };
let active: { drag: LensDrag; source: HTMLElement; dispose: () => void } | null = null;
let hover: { key: string; element: HTMLElement } | null = null;
const subscribers = new Set<() => void>();

export function lensDropKey(
  workspacePath: string,
  type: DocType,
  sectionPath: string,
  side?: SectionDropSide,
): string {
  // Folder names may contain '#' or '|'; an insertion slot cannot alias a folder.
  return JSON.stringify([workspacePath, type, sectionPath, side ?? null]);
}

export function subscribeLensDropHover(cb: () => void): () => void {
  subscribers.add(cb);
  return () => { subscribers.delete(cb); };
}

export function lensDropHoverKey(): string | null {
  return hover?.key ?? null;
}

export function hoverLensDropTarget(key: string | null, element?: HTMLElement): void {
  const previous = lensDropHoverKey();
  hover = active && key !== null && element ? { key, element } : null;
  if (previous !== lensDropHoverKey()) subscribers.forEach((cb) => cb());
}

export function endLensDrag(): void {
  const previous = active;
  active = null;
  previous?.dispose();
  hoverLensDropTarget(null);
}

/** Called when a source or target unmounts, including collapse and refresh. */
export function releaseLensDragElement(element: HTMLElement | null): void {
  if (element && active?.source === element) endLensDrag();
  else if (element && hover?.element === element) hoverLensDropTarget(null);
}

function beginDrag(drag: LensDrag, source: HTMLElement): void {
  endLensDrag();
  const controller = new AbortController();
  const capture = { capture: true, signal: controller.signal };
  let dropCleanup: number | undefined;
  const session = { drag, source, dispose: () => {
    controller.abort();
    window.clearTimeout(dropCleanup);
  } };
  active = session;
  const contains = (element: HTMLElement, target: EventTarget | null): boolean =>
    target instanceof Node && element.contains(target);

  // Capture also sees editors/terminals which consume drag events themselves.
  window.addEventListener('dragover', (event) => {
    if (!source.isConnected) { endLensDrag(); return; }
    if (hover && (!hover.element.isConnected || !contains(hover.element, event.target))) {
      hoverLensDropTarget(null);
    }
  }, capture);
  // Accepted targets stop propagation; an unhandled dragover has no valid slot.
  window.addEventListener('dragover', () => hoverLensDropTarget(null), { signal: controller.signal });
  window.addEventListener('dragleave', (event) => {
    if (hover && !contains(hover.element, event.relatedTarget)) hoverLensDropTarget(null);
  }, capture);
  window.addEventListener('drop', () => {
    // Use a task: Chromium can run microtasks between native event listeners,
    // before React's drop handler has had a chance to read the source.
    dropCleanup = window.setTimeout(() => { if (active === session) endLensDrag(); }, 0);
  }, capture);
  window.addEventListener('dragend', endLensDrag, capture);
  window.addEventListener('dragstart', endLensDrag, capture);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') endLensDrag();
  }, capture);
  window.addEventListener('blur', () => hoverLensDropTarget(null), capture);
}

export function beginLensDocDrag(drag: LensDocDrag, source: HTMLElement): void {
  beginDrag({ kind: 'doc', value: drag }, source);
}

export function beginLensSectionDrag(drag: LensSectionDrag, source: HTMLElement): void {
  beginDrag({ kind: 'section', value: drag }, source);
}

/** Reordering never changes the workspace, type or parent of a section. */
export function droppableSectionDrag(
  workspacePath: string,
  type: DocType,
  parentPath: string,
  name: string,
): LensSectionDrag | null {
  if (active?.drag.kind !== 'section') return null;
  const drag = active.drag.value;
  if (drag.workspacePath !== workspacePath || drag.type !== type || drag.parentPath !== parentPath) return null;
  return drag.name === name ? null : drag;
}

export function droppableLensDrag(workspacePath: string, type: DocType, sectionPath: string): LensDocDrag | null {
  if (active?.drag.kind !== 'doc') return null;
  const drag = active.drag.value;
  if (drag.type !== type || (drag.workspacePath === workspacePath && drag.sectionPath === sectionPath)) return null;
  return drag;
}
