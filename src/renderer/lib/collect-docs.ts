/**
 * Collection-view rows. Every collection is scoped to exactly one workspace
 * (layout v2): the default workspace's collection never contains a peer
 * workspace's documents. Pure projection helpers — deterministic, no fs.
 */
import type { DocTodo, DocType, IrisDoc, IrisWorkspace } from '@shared/types';
import { isActiveIssue } from './doc-utils';

export interface CollectedDoc {
  doc: IrisDoc;
  /** Display name of the owning workspace (project name for the default). */
  workspaceName: string;
  workspacePath: string;
}

export function collectDocs(
  workspaces: readonly IrisWorkspace[],
  type: DocType,
  workspacePath: string,
): CollectedDoc[] {
  const ws = workspaces.find((candidate) => candidate.path === workspacePath);
  if (!ws) return [];
  return ws.docs
    .filter((doc) => doc.type === type)
    .map((doc) => ({ doc, workspaceName: ws.name, workspacePath: ws.path }));
}

export interface CollectedTodo {
  doc: IrisDoc;
  todo: DocTodo;
  workspaceName: string;
  workspacePath: string;
}

/**
 * All UNCHECKED tasks across ACTIVE issues — the todo panel's read side.
 * Scoped to one workspace, like every collection.
 */
export function collectTodos(
  workspaces: readonly IrisWorkspace[],
  workspacePath: string,
): CollectedTodo[] {
  const out: CollectedTodo[] = [];
  for (const item of collectDocs(workspaces, 'issue', workspacePath)) {
    if (!isActiveIssue(item.doc)) continue;
    for (const todo of item.doc.todos) {
      if (todo.checked) continue;
      out.push({
        doc: item.doc,
        todo,
        workspaceName: item.workspaceName,
        workspacePath: item.workspacePath,
      });
    }
  }
  return out;
}

/** Date for list display: filename YYYY-MM-DD prefix, else mtime. */
export function docDate(doc: IrisDoc): string {
  const m = /^(\d{4}-\d{2}-\d{2})-/.exec(doc.name);
  if (m) return m[1]!;
  if (doc.mtimeMs > 0) {
    const d = new Date(doc.mtimeMs);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return '';
}

/** Display label of the workspace a collection is scoped to. */
export function workspaceLabel(workspaces: readonly IrisWorkspace[], workspacePath: string): string {
  return workspaces.find((ws) => ws.path === workspacePath)?.name ?? workspacePath;
}
