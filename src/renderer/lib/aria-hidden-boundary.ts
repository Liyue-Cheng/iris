/**
 * Boundary-aware drop-in for the `aria-hidden` package's `hideOthers`.
 *
 * Radix's modal Dialog/Menu call `hideOthers(content)` to mark everything
 * outside the modal as `aria-hidden`. The upstream implementation keeps two
 * kinds of nodes visible to assistive technology: the modal content and any
 * `[aria-live]` / `<script>` node. It then walks the *ancestor path* of those
 * kept nodes and stamps `aria-hidden` on their siblings.
 *
 * CodeMirror owns a `.cm-announced[aria-live]` region inside every code block.
 * That live region sits deep inside the document editor's DOM, so upstream
 * `hideOthers` treats the whole editor subtree as a keep path and stamps
 * `aria-hidden` onto the editor's own paragraphs, headings, widgets and
 * code-block internals. ProseMirror's DOMObserver reads those attribute
 * mutations as document changes: it marks ranges dirty, re-parses and rebuilds
 * node views — code blocks lose their CodeMirror instance and rendered
 * previews on every dialog open (issue 2026-11-28 编辑器重载).
 *
 * An editing surface is one atomic unit for accessibility purposes: while a
 * modal is open the editor is hidden as a whole, exactly like any other
 * pane. Live regions inside it must not turn the editor into a keep path.
 * The renderer therefore marks editing surfaces with
 * `data-editor-isolation`, and this implementation drops any keep target
 * inside such a boundary. The boundary node itself is still marked
 * `aria-hidden`, and live regions elsewhere in the app (notifications) keep
 * the upstream behaviour.
 *
 * Build wiring: `electron.vite.config.ts` aliases `aria-hidden` to this
 * module for the renderer. Keep the exported surface compatible with the
 * package (`hideOthers`, `inertOthers`, `supportsInert`).
 */

export const EDITOR_ISOLATION_ATTRIBUTE = 'data-editor-isolation';

const HIDE_MARKER = 'data-aria-hidden';

/** Nesting depth per element, mirroring the upstream package's counters so
 *  stacked dialogs restore the previous state instead of clearing it. */
const counters = new WeakMap<
  Element,
  { marker: number; control: number; preexistingControl: boolean }
>();

function isEditorBoundaryNode(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return Boolean(element?.closest(`[${EDITOR_ISOLATION_ATTRIBUTE}]`));
}

function keepTargetsOutsideEditor(
  targets: Element[],
): Element[] {
  return targets.filter((target) => !isEditorBoundaryNode(target));
}

function correctTargets(parent: Element, targets: Element[]): Element[] {
  const unwrapHost = (node: Element | null): Element | null => {
    if (!node) return null;
    const host = (node as Element & { host?: Element }).host;
    return host ?? unwrapHost(node.parentNode as Element | null);
  };
  return targets
    .map((target) => {
      if (parent.contains(target)) return target;
      const unwrapped = unwrapHost(target);
      return unwrapped && parent.contains(unwrapped) ? unwrapped : null;
    })
    .filter((target): target is Element => target !== null);
}

function applyAttributeToOthers(
  originalTargets: Element[],
  parent: Element,
  markerName: string,
  controlAttribute: string,
): () => void {
  const targets = correctTargets(parent, originalTargets);
  const elementsToKeep = new Set<Element>();
  const elementsToStop = new Set<Element>(targets);
  const keep = (element: Element | null): void => {
    if (!element || elementsToKeep.has(element)) return;
    elementsToKeep.add(element);
    keep(element.parentElement);
  };
  targets.forEach(keep);

  interface Lock {
    marker: number;
    control: number;
    preexistingControl: boolean;
  }
  const hidden: Array<[Element, Lock]> = [];
  const deep = (node: Element): void => {
    if (elementsToStop.has(node)) return;
    Array.prototype.forEach.call(node.children, (child: Element) => {
      if (elementsToKeep.has(child)) {
        deep(child);
        return;
      }
      try {
        const lock = counters.get(child) ?? {
          marker: 0,
          control: 0,
          preexistingControl: child.hasAttribute(controlAttribute),
        };
        lock.marker += 1;
        lock.control += 1;
        counters.set(child, lock);
        hidden.push([child, lock]);
        if (lock.marker === 1 && !child.hasAttribute(markerName)) {
          child.setAttribute(markerName, 'true');
        }
        if (!lock.preexistingControl) child.setAttribute(controlAttribute, 'true');
      } catch (error) {
        console.error('aria-hidden: cannot operate on ', child, error);
      }
    });
  };
  deep(parent);
  elementsToKeep.clear();

  return (): void => {
    hidden.forEach(([element, lock]) => {
      lock.marker -= 1;
      lock.control -= 1;
      if (lock.marker === 0) {
        element.removeAttribute(markerName);
        counters.delete(element);
      }
      if (lock.control === 0 && !lock.preexistingControl) {
        element.removeAttribute(controlAttribute);
      }
    });
  };
}

function resolveParent(originalTarget: Element | Element[]): Element | null {
  const sample = Array.isArray(originalTarget) ? originalTarget[0] : originalTarget;
  return sample?.ownerDocument.body ?? null;
}

/** Mark everything except `target` as aria-hidden, never entering an editing
 *  surface. Mirrors `aria-hidden`'s public `hideOthers` signature. */
export function hideOthers(
  originalTarget: Element | Element[],
  parentNode?: Element | null,
  markerName: string = HIDE_MARKER,
): () => void {
  const parent = parentNode ?? resolveParent(originalTarget);
  if (!parent) return () => null;
  const targets = Array.from(
    Array.isArray(originalTarget) ? originalTarget : [originalTarget],
  );
  // Live regions outside the editor keep upstream behaviour (toasts must stay
  // audible); live regions inside an editing surface must not pull the editor
  // into the traversal.
  targets.push(...Array.from(parent.querySelectorAll<Element>('[aria-live], script')));
  return applyAttributeToOthers(
    keepTargetsOutsideEditor(targets),
    parent,
    markerName,
    'aria-hidden',
  );
}

/** Mark everything except `target` as inert, never entering an editing
 *  surface. Mirrors `aria-hidden`'s public `inertOthers` signature. */
export function inertOthers(
  originalTarget: Element | Element[],
  parentNode?: Element | null,
  markerName: string = 'data-inert-ed',
): () => void {
  const parent = parentNode ?? resolveParent(originalTarget);
  if (!parent) return () => null;
  const targets = Array.from(
    Array.isArray(originalTarget) ? originalTarget : [originalTarget],
  );
  targets.push(...Array.from(parent.querySelectorAll<Element>('[aria-live], script')));
  return applyAttributeToOthers(
    keepTargetsOutsideEditor(targets),
    parent,
    markerName,
    'inert',
  );
}

export function supportsInert(): boolean {
  return typeof HTMLElement !== 'undefined' && HTMLElement.prototype.hasOwnProperty('inert');
}
