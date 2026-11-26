import { afterEach, describe, expect, it } from 'vitest';
import type { ExternalPathEntry } from '@shared/types';
import {
  IRIS_EXTERNAL_ORDER_MIME,
  beginExternalOrderDrag,
  dropPlacement,
  endExternalOrderDrag,
  entryDropPlacement,
  externalOrderSource,
  isNoopMove,
  reorderEntries,
} from './external-order-drag';
import { IRIS_EXTERNAL_PATH_MIME, resolveEditorPathDrop, setExternalPathDragData } from './doc-drag';

function entry(name: string, line: number): ExternalPathEntry {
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

afterEach(() => endExternalOrderDrag());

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
    setExternalPathDragData(dt, 'C:/a');
    beginExternalOrderDrag(dt, { workspacePath: '.iris', storedPath: 'a', line: 0 });

    expect(dt.types).toEqual([IRIS_EXTERNAL_PATH_MIME, 'text/plain', IRIS_EXTERNAL_ORDER_MIME]);
    expect(externalOrderSource(dt, '.iris')).toMatchObject({ line: 0 });
    expect(externalOrderSource(dt, '.iris/child')).toBeNull();
    expect(resolveEditorPathDrop(dt, () => '')).toEqual({ source: 'iris-external', paths: ['C:/a'] });

    endExternalOrderDrag();
    expect(externalOrderSource(dt, '.iris')).toBeNull();
  });
});
