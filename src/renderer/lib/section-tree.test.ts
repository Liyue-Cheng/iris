import { describe, expect, it } from 'vitest';
import type { IrisDoc } from '@shared/types';
import { buildSectionTree, sectionMatchesFilter } from './section-tree';

function doc(sectionPath: string, name: string): IrisDoc {
  const dir = sectionPath ? `/${sectionPath}` : '';
  return {
    path: `.iris/default/issue${dir}/${name}`,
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

describe('buildSectionTree', () => {
  it('derives nested sections from doc paths with subtree counts', () => {
    const tree = buildSectionTree([
      doc('', 'root.md'),
      doc('auth', 'a.md'),
      doc('auth/login', 'b.md'),
      doc('auth/login', 'c.md'),
      doc('10-later', 'd.md'),
      doc('2-early', 'e.md'),
    ]);
    expect(tree.docs.map((d) => d.name)).toEqual(['root.md']);
    expect(tree.count).toBe(6);
    // numeric prefixes sort by value
    expect(tree.children.map((n) => n.path)).toEqual(['2-early', '10-later', 'auth']);
    const auth = tree.children[2]!;
    expect(auth.count).toBe(3);
    expect(auth.children.map((n) => [n.name, n.path, n.count])).toEqual([['login', 'auth/login', 2]]);
  });

  it('creates intermediate sections that hold no docs themselves', () => {
    const tree = buildSectionTree([doc('a/b/c', 'x.md')]);
    expect(tree.children[0]).toMatchObject({ path: 'a', docs: [], count: 1 });
    expect(tree.children[0]!.children[0]!.children[0]).toMatchObject({ path: 'a/b/c', count: 1 });
  });
});

describe('empty sections', () => {
  it('includes known section folders that hold no visible docs', () => {
    const tree = buildSectionTree([doc('auth', 'a.md')], ['auth', 'empty', 'empty/nested']);
    expect(tree.children.map((n) => [n.path, n.count])).toEqual([
      ['auth', 1],
      ['empty', 0],
    ]);
    expect(tree.children[1]!.children.map((n) => n.path)).toEqual(['empty/nested']);
  });
});

describe('sectionMatchesFilter', () => {
  it('matches any segment of the section path', () => {
    expect(sectionMatchesFilter('auth/login', 'log')).toBe(true);
    expect(sectionMatchesFilter('auth/login', 'xyz')).toBe(false);
    expect(sectionMatchesFilter('', 'a')).toBe(false);
    expect(sectionMatchesFilter('auth', '')).toBe(false);
  });
});
