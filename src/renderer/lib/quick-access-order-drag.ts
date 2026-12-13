/**
 * Reordering drag for the Quick Access section.
 *
 * One gesture serves two purposes (decision A in the Quick Access reorder
 * issue): a row stamps both the Quick Access path MIME (for terminals
 * and editors) and this order MIME. Only a Quick Access list of the same
 * workspace accepts the order MIME, so where the drag lands decides
 * whether it reorders or inserts a path.
 *
 * DataTransfer payloads are unreadable during dragover, so the source
 * identity is also kept in module state for the lifetime of the drag.
 */
import type { QuickAccessPlacement, PathListEntry, QuickAccessIdentity } from '@shared/types';

export const IRIS_QUICK_ACCESS_ORDER_MIME = 'application/x-iris-quick-access-order';

let active: QuickAccessIdentity | null = null;

export function beginQuickAccessOrderDrag(dt: DataTransfer, identity: QuickAccessIdentity): void {
  active = identity;
  dt.setData(IRIS_QUICK_ACCESS_ORDER_MIME, `${identity.workspacePath}\n${identity.line}`);
}

export function endQuickAccessOrderDrag(): void {
  active = null;
}

/** The dragged entry, when this drag is a Quick Access reorder of `workspacePath`. */
export function quickAccessOrderSource(dt: DataTransfer, workspacePath: string): QuickAccessIdentity | null {
  if (!active || active.workspacePath !== workspacePath) return null;
  return dt.types.includes(IRIS_QUICK_ACCESS_ORDER_MIME) ? active : null;
}

export function dropPlacement(clientY: number, rect: Pick<DOMRect, 'top' | 'height'>): QuickAccessPlacement {
  return clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

/**
 * Placement over one entry block. A collapsed entry splits at its midpoint.
 * An expanded directory has exactly two slots, above its header and below
 * its last child, so its header maps to 'before' and its children to 'after'
 * (rect is the whole block; the indicator is drawn at the block's edges).
 */
export function entryDropPlacement(
  clientY: number,
  rect: Pick<DOMRect, 'top' | 'height'>,
  expanded: { overHeader: boolean } | null,
): QuickAccessPlacement {
  if (expanded) return expanded.overHeader ? 'before' : 'after';
  return dropPlacement(clientY, rect);
}

/** Entries in their new order; the main process remains the authority. */
export function reorderEntries(
  entries: readonly PathListEntry[],
  sourceLine: number,
  targetLine: number,
  placement: QuickAccessPlacement,
): PathListEntry[] {
  const source = entries.find((entry) => entry.line === sourceLine);
  if (!source || sourceLine === targetLine) return entries.slice();
  const rest = entries.filter((entry) => entry.line !== sourceLine);
  const anchor = rest.findIndex((entry) => entry.line === targetLine);
  if (anchor < 0) return entries.slice();
  rest.splice(anchor + (placement === 'after' ? 1 : 0), 0, source);
  return rest;
}

export function isNoopMove(
  entries: readonly PathListEntry[],
  sourceLine: number,
  targetLine: number,
  placement: QuickAccessPlacement,
): boolean {
  const next = reorderEntries(entries, sourceLine, targetLine, placement);
  return next.every((entry, index) => entry.line === entries[index]?.line);
}
