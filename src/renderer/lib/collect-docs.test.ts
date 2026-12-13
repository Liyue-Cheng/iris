import { describe, expect, it } from 'vitest';
import type { IrisDoc, IrisWorkspace } from '@shared/types';
import { collectDocs, collectTodos, workspaceLabel } from './collect-docs';

function issue(name: string, status: string, sectionPath = ''): IrisDoc {
  return {
    path: `.iris/default/issue/${name}.md`,
    name: `${name}.md`,
    type: 'issue',
    workspacePath: '.iris/default',
    sectionPath,
    title: name,
    status,
    frontmatter: { status },
    frontmatterBroken: false,
    todos: [{ line: 5, checked: false, text: `${name} task`, raw: `- [ ] ${name} task` }],
    mtimeMs: 1,
  };
}

function workspace(docs: IrisDoc[], path = '.iris/default', name = 'project'): IrisWorkspace {
  return {
    path,
    name,
    isDefault: path === '.iris/default', sections: [],
    docs: docs.map((doc) => {
      const dir = doc.sectionPath ? `${path}/issue/${doc.sectionPath}` : `${path}/issue`;
      return { ...doc, path: `${dir}/${doc.name}`, workspacePath: path };
    }),
    quickAccess: { workspacePath: path, manifestPath: `${path}/quick-access.txt`, exists: false, entries: [], diagnostics: [] },
  };
}

describe('workspace-scoped collections', () => {
  it('never mixes peer workspace documents into the default workspace collection', () => {
    const defaultWs = workspace([issue('root', 'Todo'), issue('nested', 'Todo', 'auth/login')]);
    const peer = workspace([issue('todo', 'Todo'), issue('done', 'Done')], '.iris/spike', 'spike');
    const workspaces = [defaultWs, peer];

    expect(collectDocs(workspaces, 'issue', '.iris/default').map((item) => item.doc.path)).toEqual([
      '.iris/default/issue/root.md',
      '.iris/default/issue/auth/login/nested.md',
    ]);
    expect(collectDocs(workspaces, 'issue', '.iris/spike').map((item) => item.doc.name)).toEqual(['todo.md', 'done.md']);
    expect(collectTodos(workspaces, '.iris/spike').map((item) => item.doc.name)).toEqual(['todo.md']);
    expect(collectDocs(workspaces, 'issue', '.iris/missing')).toEqual([]);
    expect(workspaceLabel(workspaces, '.iris/spike')).toBe('spike');
    expect(workspaceLabel(workspaces, '.iris/missing')).toBe('.iris/missing');
  });

  it('excludes On Hold and resolved issues while preserving soft active values', () => {
    const todos = collectTodos(
      [
        workspace([
          issue('todo', 'Todo'),
          issue('hold', 'On Hold'),
          issue('done', 'Done'),
          issue('custom', 'Custom'),
        ]),
      ],
      '.iris/default',
    );

    expect(todos.map((item) => item.doc.name)).toEqual(['todo.md', 'custom.md']);
  });
});
