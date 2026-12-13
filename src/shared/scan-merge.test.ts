import { describe, expect, it } from 'vitest';
import type { IrisDoc, IrisScanResult, IrisWorkspace } from './types';
import { isIncompleteScan, mergeIncompleteScan, scanDocPaths } from './scan-merge';

function doc(path: string, status = 'Todo'): IrisDoc {
  const parts = path.split('/');
  return {
    path,
    name: parts.at(-1)!,
    type: 'issue',
    workspacePath: parts.slice(0, 2).join('/'),
    sectionPath: parts.slice(3, -1).join('/'),
    title: null,
    status,
    frontmatter: null,
    frontmatterBroken: false,
    todos: [],
    mtimeMs: 1,
  };
}

function ws(path: string, docs: IrisDoc[], sections: IrisWorkspace['sections'] = []): IrisWorkspace {
  return {
    path,
    name: path.split('/')[1]!,
    isDefault: path === '.iris/default',
    docs,
    sections,
    quickAccess: { workspacePath: path, manifestPath: `${path}/quick-access.txt`, exists: false, entries: [], diagnostics: [] },
  };
}

function scan(workspaces: IrisWorkspace[], issues: { path: string; code: string }[] = []): IrisScanResult {
  return {
    projectRoot: '/p',
    projectName: 'p',
    hasIris: true,
    layoutError: null,
    scannedAt: 2,
    workspaces,
    completeness: { complete: issues.length === 0, issues },
  };
}

describe('mergeIncompleteScan', () => {
  const previous = scan([
    ws('.iris/default', [doc('.iris/default/issue/a.md'), doc('.iris/default/report/r.md')], [
      { type: 'issue', path: 'sec', rank: null },
    ]),
    ws('.iris/peer', [doc('.iris/peer/issue/p.md')]),
  ]);

  it('returns a complete scan unchanged', () => {
    const next = scan([ws('.iris/default', [])]);
    expect(mergeIncompleteScan(previous, next)).toBe(next);
    expect(isIncompleteScan(next)).toBe(false);
  });

  it('keeps documents and sections under an unreadable folder', () => {
    const next = scan(
      [ws('.iris/default', [doc('.iris/default/report/r.md', 'Done'), doc('.iris/default/report/new.md')]), ws('.iris/peer', [])],
      [{ path: '.iris/default/issue', code: 'EACCES' }],
    );
    const merged = mergeIncompleteScan(previous, next);
    expect([...scanDocPaths(merged)].sort()).toEqual([
      '.iris/default/issue/a.md',
      '.iris/default/report/new.md',
      '.iris/default/report/r.md',
    ]);
    // Successfully read parts come from the new scan.
    expect(merged.workspaces[0]!.docs.find((d) => d.path.endsWith('r.md'))!.status).toBe('Done');
    expect(merged.workspaces[0]!.sections).toEqual([{ type: 'issue', path: 'sec', rank: null }]);
    // A readable workspace that lost a document really lost it.
    expect(merged.workspaces[1]!.docs).toEqual([]);
  });

  it('keeps the previous projection of an unreadable document', () => {
    const next = scan(
      [ws('.iris/default', [doc('.iris/default/issue/a.md', null as unknown as string), doc('.iris/default/report/r.md')]), ws('.iris/peer', [doc('.iris/peer/issue/p.md')])],
      [{ path: '.iris/default/issue/a.md', code: 'EBUSY' }],
    );
    const merged = mergeIncompleteScan(previous, next);
    expect(merged.workspaces[0]!.docs.find((d) => d.path.endsWith('a.md'))!.status).toBe('Todo');
  });

  it('keeps a whole workspace that failed', () => {
    const next = scan([ws('.iris/default', previous.workspaces[0]!.docs)], [{ path: '.iris/peer', code: 'ENOENT' }]);
    const merged = mergeIncompleteScan(previous, next);
    expect(merged.workspaces.map((w) => w.path)).toEqual(['.iris/default', '.iris/peer']);
  });

  it('keeps everything when .iris itself was unreadable', () => {
    const next = scan([], [{ path: '.iris', code: 'EACCES' }]);
    const merged = mergeIncompleteScan(previous, next);
    expect(merged.workspaces).toBe(previous.workspaces);
    expect(merged.completeness).toEqual(next.completeness);
  });

  it('accepts an incomplete scan as-is without a previous projection', () => {
    const next = scan([], [{ path: '.iris/default/issue', code: 'EACCES' }]);
    expect(mergeIncompleteScan(null, next)).toBe(next);
  });
});
