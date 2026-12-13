import { describe, expect, it } from 'vitest';
import type { IrisScanResult } from './types';
import { applyOverlays, duplicateDocPaths, moveTargetTaken, movedDocPath, overlayState, type ScanOverlay } from './scan-overlay';

const ISSUE = '.iris/default/issue';

function scan(paths: string[], sections: Array<[string, number | null]> = []): IrisScanResult {
  return {
    projectRoot: 'E:/p', projectName: 'p', hasIris: true, layoutError: null, scannedAt: 1,
    workspaces: [{
      path: '.iris/default', name: 'p', isDefault: true,
      sections: sections.map(([path, rank]) => ({ type: 'issue' as const, path, rank })),
      docs: paths.map((path) => ({
        path, name: path.split('/').at(-1)!, type: 'issue' as const, workspacePath: '.iris/default',
        sectionPath: path.slice(ISSUE.length + 1).split('/').slice(0, -1).join('/'),
        title: null, status: 'Todo', frontmatter: null, frontmatterBroken: false, todos: [], mtimeMs: 1,
      })),
      quickAccess: { workspacePath: '.iris/default', manifestPath: '.iris/default/quick-access.txt', exists: false, entries: [], diagnostics: [] },
    }],
  } as IrisScanResult;
}

const move = (from: string, sectionPath: string): ScanOverlay => ({
  kind: 'docMove', from, to: movedDocPath(from, sectionPath)!, sectionPath,
});
const docs = (result: IrisScanResult): string[] => result.workspaces[0]!.docs.map((doc) => doc.path);

describe('document move overlays', () => {
  it('applies while the base predates the move and becomes a no-op once reflected', () => {
    const overlay = move(`${ISSUE}/a.md`, 'dest');
    const before = scan([`${ISSUE}/a.md`, `${ISSUE}/b.md`]);
    expect(overlayState(before, overlay)).toBe('pending');
    expect(docs(applyOverlays(before, [overlay]))).toEqual([`${ISSUE}/b.md`, `${ISSUE}/dest/a.md`]);
    const after = scan([`${ISSUE}/b.md`, `${ISSUE}/dest/a.md`]);
    expect(overlayState(after, overlay)).toBe('reflected');
    expect(applyOverlays(after, [overlay])).toBe(after);
  });

  it('never produces a duplicate path when the target appeared in the base', () => {
    const overlay = move(`${ISSUE}/a.md`, 'dest');
    const base = scan([`${ISSUE}/a.md`, `${ISSUE}/dest/a.md`]);
    expect(overlayState(base, overlay)).toBe('blocked');
    expect(duplicateDocPaths(applyOverlays(base, [overlay]))).toEqual([]);
  });

  it('treats a same-stem document of another format (any case) as taking the name', () => {
    const base = scan([`${ISSUE}/a.md`, `${ISSUE}/dest/A.html`]);
    expect(moveTargetTaken(base, `${ISSUE}/a.md`, `${ISSUE}/dest/a.md`)).toBe(true);
  });
});

describe('section order overlays', () => {
  it('ranks the listed siblings and reports reflected once the base agrees', () => {
    const overlay: ScanOverlay = { kind: 'sectionOrder', workspacePath: '.iris/default', type: 'issue', parentPath: '', names: ['y', 'x'] };
    const base = scan([], [['x', null], ['y', null]]);
    const shown = applyOverlays(base, [overlay]);
    expect(shown.workspaces[0]!.sections.map((s) => [s.path, s.rank])).toEqual([['x', 1], ['y', 0]]);
    expect(overlayState(shown, overlay)).toBe('reflected');
  });
});
