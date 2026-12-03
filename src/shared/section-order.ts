/**
 * Section order (layout v2): a type folder or a section folder may hold an
 * `order.txt` listing its direct subsections, one name per line, written as
 * `name/`. It is a display hint only — membership always comes from the
 * folders themselves — so a stale, missing or malformed file can only make
 * the order wrong, never hide or misplace a section.
 *
 * Reading is forgiving: blank lines, `#` comments, names with a path
 * separator and repeated names (after the first) are ignored, and the
 * trailing `/` is optional. Sections the file does not list sort after the
 * listed ones, by name. Pure helpers shared by the scanner, the section
 * verbs and the lens tree.
 */

export const SECTION_ORDER_FILE = 'order.txt';

/** Ordered, de-duplicated section names from an `order.txt` body. */
export function parseSectionOrder(text: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const name = line.endsWith('/') ? line.slice(0, -1).trim() : line;
    if (name === '' || name === '.' || name === '..' || /[\\/]/.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/** `order.txt` body for an ordered list of section names. */
export function serializeSectionOrder(names: readonly string[]): string {
  return names.map((name) => `${name}/\n`).join('');
}

/** Name → position in the list (first occurrence wins). */
export function sectionRanks(names: readonly string[]): Map<string, number> {
  const ranks = new Map<string, number>();
  names.forEach((name, index) => {
    if (!ranks.has(name)) ranks.set(name, index);
  });
  return ranks;
}

/** Section names sort by name, numeric prefixes by value (`2-x` < `10-x`). */
export const compareSectionNames = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** Listed sections first (by rank), then unlisted ones by name. */
export function compareRankedSections(
  a: { name: string; rank: number | null },
  b: { name: string; rank: number | null },
): number {
  if (a.rank !== null && b.rank !== null) return a.rank - b.rank || compareSectionNames(a.name, b.name);
  if (a.rank !== null) return -1;
  if (b.rank !== null) return 1;
  return compareSectionNames(a.name, b.name);
}

/** Replace one name in place (a section rename); unchanged when absent. */
export function renameInSectionOrder(names: readonly string[], from: string, to: string): string[] {
  return names.map((name) => (name === from ? to : name)).filter((name, i, all) => all.indexOf(name) === i);
}

/** Drop one name (a deleted section). */
export function removeFromSectionOrder(names: readonly string[], name: string): string[] {
  return names.filter((candidate) => candidate !== name);
}

/**
 * Replace one name by a run of names at the same position (a section deleted
 * with `keep-docs`: its subsections take its place in the parent's order).
 * Names already listed elsewhere keep their own position.
 */
export function spliceIntoSectionOrder(
  names: readonly string[],
  name: string,
  replacement: readonly string[],
): string[] {
  const index = names.indexOf(name);
  if (index < 0) return [...names];
  const rest = names.filter((candidate) => candidate !== name);
  const run = replacement.filter((candidate) => !rest.includes(candidate));
  return [...rest.slice(0, index), ...run, ...rest.slice(index)];
}

/** Where a dragged section lands relative to the hovered sibling. */
export type SectionDropSide = 'before' | 'after';

/** The sibling order after dropping `dragged` before/after `target`. */
export function reorderedSiblings(
  siblings: readonly string[],
  dragged: string,
  target: string,
  side: SectionDropSide,
): string[] {
  if (!siblings.includes(dragged) || dragged === target) return [...siblings];
  const rest = siblings.filter((name) => name !== dragged);
  const at = rest.indexOf(target);
  if (at < 0) return [...siblings];
  rest.splice(side === 'before' ? at : at + 1, 0, dragged);
  return rest;
}
