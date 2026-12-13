import { describe, expect, it } from 'vitest';
import {
  classifyLayout,
  DEFAULT_WORKSPACE_PATH,
  docPath,
  isValidWorkspacePath,
  isWorkspacePath,
  normalizeSectionPath,
  parentSectionPath,
  parseDocPath,
  rebaseMarkdownLinks,
  rebaseRelativeTarget,
  sectionAncestors,
  sectionDirPath,
  sectionLeafName,
  validateWorkspaceName,
  workspaceOf,
} from './layout';

describe('layout v2 path grammar', () => {
  it('parses workspace, type, section and file from a doc path', () => {
    expect(parseDocPath('.iris/default/issue/auth/login/2026-01-01-x.md')).toEqual({
      workspacePath: '.iris/default',
      workspaceName: 'default',
      type: 'issue',
      sectionPath: 'auth/login',
      fileName: '2026-01-01-x.md',
    });
    expect(parseDocPath('.iris/spike/status/a.md')).toMatchObject({ sectionPath: '', workspacePath: '.iris/spike' });
    expect(parseDocPath('.iris\\default\\report\\r.html')).toMatchObject({ type: 'report' });
  });

  it('rejects paths that do not follow the grammar', () => {
    expect(parseDocPath('.iris/issue/old.md')).toBeNull(); // legacy layout
    expect(parseDocPath('.iris/default/notes/a.md')).toBeNull(); // not a type
    expect(parseDocPath('.iris/default/issue/../x.md')).toBeNull();
    expect(parseDocPath('docs/default/issue/a.md')).toBeNull();
    expect(parseDocPath('.iris/status/issue/a.md')).toBeNull(); // reserved workspace name
  });

  it('builds paths symmetrically', () => {
    expect(sectionDirPath(DEFAULT_WORKSPACE_PATH, 'issue', '')).toBe('.iris/default/issue');
    expect(docPath('.iris/peer', 'misc', 'a/b', 'n.md')).toBe('.iris/peer/misc/a/b/n.md');
    expect(workspaceOf('.iris/peer/misc/a/b/n.md')).toBe('.iris/peer');
  });

  it('reserves default, type names and project files case-insensitively', () => {
    for (const name of ['default', 'Default', 'issue', 'MISC', 'settings.json', 'Settings-Protocol.MD', 'Styles.JSON']) {
      expect(validateWorkspaceName(name)).toBe('reserved');
    }
    for (const name of ['', ' x', '.hidden', 'a/b', 'a:b', 'x.assets', 'trailing.']) {
      expect(validateWorkspaceName(name)).toBe('invalid');
    }
    expect(validateWorkspaceName('spike-auth')).toBeNull();
    expect(isWorkspacePath('.iris/spike-auth')).toBe(true);
    expect(isWorkspacePath(DEFAULT_WORKSPACE_PATH)).toBe(false);
    expect(isValidWorkspacePath(DEFAULT_WORKSPACE_PATH)).toBe(true);
    expect(isValidWorkspacePath('.iris/a/b')).toBe(false);
  });

  it('normalizes user-entered section paths', () => {
    expect(normalizeSectionPath('')).toBe('');
    expect(normalizeSectionPath('  auth / login ')).toBe('auth/login');
    expect(normalizeSectionPath('auth\\login/')).toBe('auth/login');
    expect(normalizeSectionPath('report')).toBe('report'); // type names are plain sections
    expect(normalizeSectionPath('../x')).toBeNull();
    expect(normalizeSectionPath('a//b')).toBeNull();
    expect(normalizeSectionPath('.hidden')).toBeNull();
    expect(normalizeSectionPath('doc.assets')).toBeNull();
    expect(normalizeSectionPath('a*b')).toBeNull();
  });

  it('walks section ancestry', () => {
    expect(sectionAncestors('a/b/c')).toEqual(['a', 'a/b', 'a/b/c']);
    expect(sectionAncestors('')).toEqual([]);
    expect(parentSectionPath('a/b')).toBe('a');
    expect(parentSectionPath('a')).toBe('');
    expect(sectionLeafName('a/b')).toBe('b');
  });
});

describe('classifyLayout', () => {
  it('classifies by the top level of .iris/', () => {
    expect(classifyLayout({ dirs: null })).toBe('none');
    expect(classifyLayout({ dirs: [] })).toBe('uninitialized');
    expect(classifyLayout({ dirs: ['default', 'peer'] })).toBe('v2');
    expect(classifyLayout({ dirs: ['issue', 'spike'] })).toBe('invalid');
    expect(classifyLayout({ dirs: ['issue', 'default'] })).toBe('invalid');
    expect(classifyLayout({ dirs: ['Default'] })).toBe('invalid');
  });
});

describe('relative link rebasing', () => {
  const from = '.iris/default/issue/a.md';
  const to = '.iris/default/issue/auth/a.md';

  it('keeps every target resolving to the same place from the new depth', () => {
    expect(rebaseRelativeTarget('../../../src/x.ts', from, to)).toBe('../../../../src/x.ts');
    expect(rebaseRelativeTarget('../status/s.md#top', from, to)).toBe('../../status/s.md#top');
    expect(rebaseRelativeTarget('b.md', from, to)).toBe('../b.md');
    expect(rebaseRelativeTarget('https://x.dev/a', from, to)).toBe('https://x.dev/a');
    expect(rebaseRelativeTarget('#heading', from, to)).toBe('#heading');
    expect(rebaseRelativeTarget('/abs/path', from, to)).toBe('/abs/path');
    expect(rebaseRelativeTarget('C:/abs', from, to)).toBe('C:/abs');
  });

  it('follows targets that moved along with the document', () => {
    const companion = (p: string): string =>
      p.startsWith('.iris/default/issue/a.assets/')
        ? `.iris/default/issue/auth/a.assets/${p.slice('.iris/default/issue/a.assets/'.length)}`
        : p;
    expect(rebaseRelativeTarget('./a.assets/img.png', from, to, companion)).toBe('./a.assets/img.png');
  });

  it('rewrites links, images, references and html attributes but not code', () => {
    const text = [
      'See [s](../status/s.md) and ![i](./a.assets/i.png).',
      '[ref]: ../../../README.md',
      '<img src="../../../docs/x.png">',
      '`[c](../status/s.md)`',
      '```',
      '[fenced](../status/s.md)',
      '```',
      '',
    ].join('\n');
    const companion = (p: string): string => p.replace('.iris/default/issue/a.assets', '.iris/default/issue/auth/a.assets');
    expect(rebaseMarkdownLinks(text, from, to, companion)).toBe([
      'See [s](../../status/s.md) and ![i](./a.assets/i.png).',
      '[ref]: ../../../../README.md',
      '<img src="../../../../docs/x.png">',
      '`[c](../status/s.md)`',
      '```',
      '[fenced](../status/s.md)',
      '```',
      '',
    ].join('\n'));
  });
});
