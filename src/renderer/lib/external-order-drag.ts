/**
 * Reordering drag for the External section.
 *
 * One gesture serves two purposes (decision A in the External reorder
 * issue): a row stamps both the existing external-path MIME (for terminals
 * and editors) and this order MIME. Only an External list of the same
 * workspace accepts the order MIME, so where the drag lands decides
 * whether it reorders or inserts a path.
 *
 * DataTransfer payloads are unreadable during dragover, so the source
 * identity is also kept in module state for the lifetime of the drag.
 */
import type { ExternalMovePlacement, ExternalPathEntry, ExternalPathIdentity } from '@shared/types';

export const IRIS_EXTERNAL_ORDER_MIME = 'application/x-iris-external-order';

let active: ExternalPathIdentity | null = null;

export function beginExternalOrderDrag(dt: DataTransfer, identity: ExternalPathIdentity): void {
  active = identity;
  dt.setData(IRIS_EXTERNAL_ORDER_MIME, `${identity.workspacePath}\n${identity.line}`);
}

export function endExternalOrderDrag(): void {
  active = null;
}

/** The dragged entry, when this drag is an External reorder of `workspacePath`. */
export function externalOrderSource(dt: DataTransfer, workspacePath: string): ExternalPathIdentity | null {
  if (!active || active.workspacePath !== workspacePath) return null;
  return dt.types.includes(IRIS_EXTERNAL_ORDER_MIME) ? active : null;
}

export function dropPlacement(clientY: number, rect: Pick<DOMRect, 'top' | 'height'>): ExternalMovePlacement {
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
): ExternalMovePlacement {
  if (expanded) return expanded.overHeader ? 'before' : 'after';
  return dropPlacement(clientY, rect);
}

/** Entries in their new order; the main process remains the authority. */
export function reorderEntries(
  entries: readonly ExternalPathEntry[],
  sourceLine: number,
  targetLine: number,
  placement: ExternalMovePlacement,
): ExternalPathEntry[] {
  const source = entries.find((entry) => entry.line === sourceLine);
  if (!source || sourceLine === targetLine) return entries.slice();
  const rest = entries.filter((entry) => entry.line !== sourceLine);
  const anchor = rest.findIndex((entry) => entry.line === targetLine);
  if (anchor < 0) return entries.slice();
  rest.splice(anchor + (placement === 'after' ? 1 : 0), 0, source);
  return rest;
}

export function isNoopMove(
  entries: readonly ExternalPathEntry[],
  sourceLine: number,
  targetLine: number,
  placement: ExternalMovePlacement,
): boolean {
  const next = reorderEntries(entries, sourceLine, targetLine, placement);
  return next.every((entry, index) => entry.line === entries[index]?.line);
}
