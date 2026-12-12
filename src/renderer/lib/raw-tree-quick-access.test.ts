import { describe, expect, it } from 'vitest';
import type { PathListEntry, IrisWorkspace } from '@shared/types';
import {
  quickAccessTargetKey,
  indexQuickAccessConnections,
} from './raw-tree-quick-access';

function entry(path: string, line: number): PathListEntry {
  return {
    storedPath: path,
    absolutePath: path,
    name: path.split(/[\\/]/).pop() ?? path,
    kind: 'file',
    exists: true,
    line,
    error: null,
  };
}

function workspace(
  path: string,
  name: string,
  entries: PathListEntry[],
): IrisWorkspace {
  return {
    path,
    name,
    isDefault: path === '.iris/default', sections: [],
    docs: [],
    quickAccess: {
      workspacePath: path,
      manifestPath: `${path}/quick-access.txt`,
      exists: true,
      entries,
      diagnostics: [],
    },
  };
}

describe('RawTree external connection projection', () => {
  it('indexes one project item against every workspace that references it', () => {
    const absolute = 'C:\\project\\src\\shared.ts';
    const workspaces = [
      workspace('.iris/default', 'project', [entry(absolute, 2)]),
      workspace('.iris/spike', 'spike', [entry(absolute, 0)]),
    ];

    const index = indexQuickAccessConnections(workspaces, true);

    expect(index.get(quickAccessTargetKey('c:\\PROJECT\\src\\shared.ts', true))).toEqual([
      expect.objectContaining({ workspacePath: '.iris/default', workspaceName: 'project' }),
      expect.objectContaining({ workspacePath: '.iris/spike', workspaceName: 'spike' }),
    ]);
  });

  it('ignores unavailable entries and preserves POSIX case sensitivity', () => {
    const missing = { ...entry('/repo/src/a.ts', 0), absolutePath: null, exists: false };
    const root = workspace('.iris/default', 'project', [missing, entry('/repo/src/A.ts', 1)]);

    const index = indexQuickAccessConnections([root], false);

    expect(index.has('/repo/src/a.ts')).toBe(false);
    expect(index.get('/repo/src/A.ts')).toHaveLength(1);
  });
});
