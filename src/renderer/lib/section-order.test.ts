import { describe, expect, it } from 'vitest';
import type { IrisDoc } from '@shared/types';
import {
  parseSectionOrder,
  removeFromSectionOrder,
  renameInSectionOrder,
  serializeSectionOrder,
  reorderedSiblings,
  spliceIntoSectionOrder,
} from '@shared/section-order';
import { buildSectionTree } from './section-tree';

function doc(sectionPath: string, name: string): IrisDoc {
  return {
    path: `.iris/default/issue/${sectionPath}/${name}`,
    name,
    type: 'issue',
    workspacePath: '.iris/default',
    sectionPath,
    title: null,
    status: 'Todo',
    frontmatter: null,
    frontmatterBroken: false,
    todos: [],
    mtimeMs: 0,
  };
}

describe('order.txt parsing', () => {
  it('is forgiving: blanks, comments, separators, duplicates and a missing slash', () => {
    const text = '﻿# top\r\nci/\n\n  auth  \nci/\na/b/\n../\nbilling/\n';
    expect(parseSectionOrder(text)).toEqual(['ci', 'auth', 'billing']);
  });

  it('round-trips through serialize', () => {
    expect(serializeSectionOrder(['b', 'a'])).toBe('b/\na/\n');
    expect(parseSectionOrder(serializeSectionOrder(['b', 'a']))).toEqual(['b', 'a']);
  });

  it('edits for rename, delete and lift', () => {
    expect(renameInSectionOrder(['a', 'b'], 'b', 'c')).toEqual(['a', 'c']);
    expect(renameInSectionOrder(['a', 'b'], 'b', 'a')).toEqual(['a']);
    expect(removeFromSectionOrder(['a', 'b'], 'a')).toEqual(['b']);
    expect(spliceIntoSectionOrder(['a', 'x', 'b'], 'x', ['y', 'z'])).toEqual(['a', 'y', 'z', 'b']);
    // already listed names keep their own place; an unlisted section changes nothing
    expect(spliceIntoSectionOrder(['a', 'x', 'y'], 'x', ['y', 'z'])).toEqual(['a', 'z', 'y']);
    expect(spliceIntoSectionOrder(['a'], 'x', ['y'])).toEqual(['a']);
  });
});

describe('ranked section tree', () => {
  it('puts listed sections first by rank, then the rest by name', () => {
    const tree = buildSectionTree(
      [doc('auth', 'a.md'), doc('billing', 'b.md')],
      ['auth', 'billing', 'ci', 'zeta', 'ci/b', 'ci/a'],
      new Map<string, number | null>([
        ['zeta', 0],
        ['billing', 1],
        ['ci/b', 0],
      ]),
    );
    expect(tree.children.map((node) => node.name)).toEqual(['zeta', 'billing', 'auth', 'ci']);
    expect(tree.children[3]!.children.map((node) => node.name)).toEqual(['b', 'a']);
  });
});

describe('reorderedSiblings', () => {
  const siblings = ['a', 'b', 'c', 'd'];
  it('moves the dragged section before or after the target', () => {
    expect(reorderedSiblings(siblings, 'd', 'b', 'before')).toEqual(['a', 'd', 'b', 'c']);
    expect(reorderedSiblings(siblings, 'a', 'c', 'after')).toEqual(['b', 'c', 'a', 'd']);
    expect(reorderedSiblings(siblings, 'a', 'b', 'before')).toEqual(siblings);
  });

  it('leaves the order alone for an unknown target', () => {
    expect(reorderedSiblings(siblings, 'a', 'zz', 'after')).toEqual(siblings);
  });

  it('does not reintroduce a removed source or move a section onto itself', () => {
    expect(reorderedSiblings(siblings, 'removed', 'b', 'after')).toEqual(siblings);
    expect(reorderedSiblings(siblings, 'b', 'b', 'before')).toEqual(siblings);
    expect(reorderedSiblings(siblings, 'b', 'b', 'after')).toEqual(siblings);
  });
});
