import { afterEach, describe, expect, it } from 'vitest';
import type { PathListEntry } from '@shared/types';
import {
  IRIS_QUICK_ACCESS_ORDER_MIME,
  beginQuickAccessOrderDrag,
  dropPlacement,
  endQuickAccessOrderDrag,
  entryDropPlacement,
  quickAccessOrderSource,
  isNoopMove,
  reorderEntries,
} from './quick-access-order-drag';
import { IRIS_QUICK_ACCESS_PATH_MIME, resolveEditorPathDrop, setQuickAccessPathDragData } from './doc-drag';

function entry(name: string, line: number): PathListEntry {
  return { name, storedPath: name, absolutePath: `C:/${name}`, kind: 'file', exists: true, line, error: null };
}

function transfer(): DataTransfer {
  const data = new Map<string, string>();
  return {
    get types() { return [...data.keys()]; },
    files: [],
    setData: (type: string, value: string) => { data.set(type, value); },
    getData: (type: string) => data.get(type) ?? '',
    effectAllowed: 'all',
  } as unknown as DataTransfer;
}

afterEach(() => endQuickAccessOrderDrag());

describe('external order drag', () => {
  const entries = [entry('a', 0), entry('b', 2), entry('c', 3)];

  it('reorders before and after an anchor', () => {
    expect(reorderEntries(entries, 3, 0, 'before').map((item) => item.name)).toEqual(['c', 'a', 'b']);
    expect(reorderEntries(entries, 0, 2, 'after').map((item) => item.name)).toEqual(['b', 'a', 'c']);
  });

  it('detects drops that leave the order unchanged', () => {
    expect(isNoopMove(entries, 0, 2, 'before')).toBe(true);
    expect(isNoopMove(entries, 2, 0, 'after')).toBe(true);
    expect(isNoopMove(entries, 2, 2, 'before')).toBe(true);
    expect(isNoopMove(entries, 0, 2, 'after')).toBe(false);
  });

  it('splits a row at its vertical midpoint', () => {
    expect(dropPlacement(104, { top: 100, height: 20 })).toBe('before');
    expect(dropPlacement(115, { top: 100, height: 20 })).toBe('after');
  });

  it('gives an expanded directory only its outer slots', () => {
    const block = { top: 100, height: 200 };
    expect(entryDropPlacement(118, block, { overHeader: true })).toBe('before');
    expect(entryDropPlacement(130, block, { overHeader: false })).toBe('after');
    expect(entryDropPlacement(118, { top: 100, height: 20 }, null)).toBe('after');
  });

  it('only reorders within the source workspace and keeps the path payload for editors', () => {
    const dt = transfer();
    setQuickAccessPathDragData(dt, 'C:/a');
    beginQuickAccessOrderDrag(dt, { workspacePath: '.iris', storedPath: 'a', line: 0 });

    expect(dt.types).toEqual([IRIS_QUICK_ACCESS_PATH_MIME, 'text/plain', IRIS_QUICK_ACCESS_ORDER_MIME]);
    expect(quickAccessOrderSource(dt, '.iris')).toMatchObject({ line: 0 });
    expect(quickAccessOrderSource(dt, '.iris/child')).toBeNull();
    expect(resolveEditorPathDrop(dt, () => '')).toEqual({ source: 'iris-quick-access', paths: ['C:/a'] });

    endQuickAccessOrderDrag();
    expect(quickAccessOrderSource(dt, '.iris')).toBeNull();
  });
});
