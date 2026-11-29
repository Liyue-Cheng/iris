/**
 * Section tree of one lens type section (layout v2): sections are the
 * directories below a type folder — the scanned section folders (empty ones
 * included) plus every visible document's `sectionPath`. Pure helpers.
 */
import type { IrisDoc } from '@shared/types';
import { parentSectionPath, sectionLeafName } from '@shared/layout';

/** A section name hit shows that section's whole subtree. */
export function sectionMatchesFilter(sectionPath: string, filter: string): boolean {
  if (filter === '' || sectionPath === '') return false;
  return sectionPath.split('/').some((segment) => segment.toLowerCase().includes(filter));
}

/** Section names sort by path, numeric prefixes by value (`2-x` < `10-x`). */
export const compareSectionNames = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export interface SectionNode {
  name: string;
  /** Full section path relative to the type folder. */
  path: string;
  docs: IrisDoc[];
  children: SectionNode[];
  /** Visible docs in this node and every descendant. */
  count: number;
}

/** Build the section tree from visible docs plus known section folders. */
export function buildSectionTree(
  docs: readonly IrisDoc[],
  sectionPaths: readonly string[] = [],
): SectionNode {
  const root: SectionNode = { name: '', path: '', docs: [], children: [], count: 0 };
  const index = new Map<string, SectionNode>([['', root]]);
  const nodeFor = (path: string): SectionNode => {
    const existing = index.get(path);
    if (existing) return existing;
    const parent = nodeFor(parentSectionPath(path));
    const node: SectionNode = { name: sectionLeafName(path), path, docs: [], children: [], count: 0 };
    parent.children.push(node);
    index.set(path, node);
    return node;
  };
  for (const path of sectionPaths) if (path !== '') nodeFor(path);
  for (const doc of docs) nodeFor(doc.sectionPath).docs.push(doc);
  const finish = (node: SectionNode): number => {
    node.children.sort((a, b) => compareSectionNames(a.name, b.name));
    node.count = node.docs.length + node.children.reduce((sum, child) => sum + finish(child), 0);
    return node.count;
  };
  finish(root);
  return root;
}
