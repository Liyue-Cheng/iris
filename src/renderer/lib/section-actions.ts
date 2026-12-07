/**
 * Section gestures of the lens tree (layout v2): move a document to another
 * section of the same workspace + type, and rename a section folder.
 *
 * Both are human gestures. Any unsaved draft of an affected document is
 * flushed first (the move renames the file on disk), and afterwards the
 * open editor / collection selection follow the new paths instead of
 * reading the old path's unlink as a deletion.
 *
 * Every action is bound to the project it started in (issue 2026-12-02,
 * follow-up finding 2): the scope is captured before the first await,
 * re-checked after every await, and passed explicitly as `expectedScope`, so
 * an action can never be re-interpreted as a command for a project the user
 * switched to meanwhile — main refuses it as stale instead.
 */
import type {
  DocMoveResult,
  DocType,
  ProjectScope,
  SectionDeleteMode,
  SectionDeleteResult,
} from '@shared/types';
import { pipeline } from '@renderer/cpu';
import { editorStore } from '@renderer/stores/editor-store';
import { projectStore } from '@renderer/stores/project-store';
import { notify } from '@renderer/stores/notification-store';
import { leftPanePrefs } from './left-pane-prefs';
import { translate } from '@renderer/i18n';

async function flushIfEditing(affects: (path: string) => boolean): Promise<boolean> {
  const session = editorStore.get();
  if (!session || !affects(session.path)) return true;
  return editorStore.flushBeforeSwitch('view-switch');
}

function reportFailure(key: string, title: string, err: unknown): void {
  notify({
    dedupeKey: key,
    level: 'error',
    title,
    message: err instanceof Error ? err.message : String(err),
  });
}

/** Payload addressed to the project the action started in. */
function scoped<T extends object>(scope: ProjectScope, payload: T): T & { expectedScope: ProjectScope } {
  return { ...payload, expectedScope: scope };
}

/** Error for an action whose project went away while it waited. */
function staleScopeError(): Error {
  return new Error(translate('layout.projectChanged'));
}

export async function moveDocToSection(path: string, sectionPath: string): Promise<boolean> {
  const scope = projectStore.actionScope();
  if (!scope) return false;
  if (!(await flushIfEditing((candidate) => candidate === path))) return false;
  if (!projectStore.isActionCurrent(scope)) return false;
  // The left pane shows the drop at once (an overlay over the last snapshot);
  // the operation registry also keeps the source's unlink from reading as a
  // deletion while the move runs.
  const preview = projectStore.previewDocMove(scope, path, sectionPath);
  if (!preview.ok) {
    if (preview.reason === 'conflict') {
      reportFailure(`doc-move:${path}`, translate('layout.moveDocumentFailed'), new Error(translate('layout.moveDocumentConflict')));
    } else if (preview.reason === 'busy') {
      reportFailure(`doc-move:${path}`, translate('layout.moveDocumentFailed'), new Error(translate('layout.moveDocumentBusy')));
    }
    return false;
  }
  try {
    const result = (await pipeline.dispatch('doc.move', scoped(scope, { path, sectionPath }))) as DocMoveResult;
    await projectStore.followMovedDocs(scope, result.moves);
    projectStore.settleOp(preview.opId, 'success');
    if (projectStore.isActionCurrent(scope)) projectStore.revealDoc(scope, preview.to);
    return true;
  } catch (err) {
    projectStore.settleOp(preview.opId, 'failure');
    if (projectStore.isActionCurrent(scope)) {
      reportFailure(`doc-move:${path}`, translate('layout.moveDocumentFailed'), err);
    }
    return false;
  }
}

/**
 * Save a new order for the direct subsections of one folder. The lens shows
 * it at once; the rescan afterwards (or on failure, the rollback) makes it
 * exact.
 */
export async function reorderSections(target: {
  workspacePath: string;
  type: DocType;
  parentPath: string;
  names: string[];
}): Promise<boolean> {
  const scope = projectStore.actionScope();
  if (!scope) return false;
  const opId = projectStore.previewSectionOrder(scope, target);
  try {
    await pipeline.dispatch('section.reorder', scoped(scope, target));
    await projectStore.rescanScope(scope);
    if (opId) projectStore.settleOp(opId, 'success');
    return true;
  } catch (err) {
    if (opId) projectStore.settleOp(opId, 'failure');
    if (projectStore.isActionCurrent(scope)) {
      reportFailure(
        `section-reorder:${target.workspacePath}|${target.type}|${target.parentPath}`,
        translate('layout.reorderSectionsFailed'),
        err,
      );
    }
    return false;
  }
}

/** Create an empty section; failures propagate to the dialog. */
export async function createSection(target: {
  workspacePath: string;
  type: DocType;
  sectionPath: string;
}): Promise<string> {
  const scope = projectStore.actionScope();
  if (!scope) throw staleScopeError();
  const result = (await pipeline.dispatch('section.create', scoped(scope, target))) as { sectionPath: string };
  if (projectStore.isActionCurrent(scope)) {
    leftPanePrefs.revealDocument(scope.root, target.workspacePath, target.type, result.sectionPath);
    await projectStore.rescanScope(scope);
  }
  return result.sectionPath;
}

export async function renameSection(target: {
  workspacePath: string;
  type: DocType;
  sectionPath: string;
  newName: string;
}): Promise<boolean> {
  const scope = projectStore.actionScope();
  if (!scope) return false;
  const prefix = `${target.workspacePath}/${target.type}/${target.sectionPath}/`;
  if (!(await flushIfEditing((candidate) => candidate.startsWith(prefix)))) return false;
  if (!projectStore.isActionCurrent(scope)) return false;
  const opId = projectStore.beginMoveTransaction(scope, (candidate) => candidate.startsWith(prefix));
  try {
    // Failures propagate: the rename dialog shows them inline.
    const result = (await pipeline.dispatch('section.rename', scoped(scope, target))) as DocMoveResult & {
      sectionPath: string;
    };
    if (projectStore.isActionCurrent(scope)) {
      leftPanePrefs.renameSection(
        scope.root,
        target.workspacePath,
        target.type,
        target.sectionPath,
        result.sectionPath,
      );
    }
    await projectStore.followMovedDocs(scope, result.moves);
    projectStore.settleOp(opId, 'success');
    return true;
  } catch (err) {
    projectStore.settleOp(opId, 'failure');
    throw err;
  }
}

/**
 * Delete a section folder. Sessions anchored to documents that will be
 * trashed are re-anchored to the workspace first (the PTY lives on); with
 * `keep-docs` the lifted documents keep their sessions via the moves.
 * Failures propagate: the delete dialog shows them inline.
 */
export async function deleteSection(
  target: { workspacePath: string; type: DocType; sectionPath: string },
  mode: SectionDeleteMode,
  anchoredSessionIds: readonly string[] = [],
): Promise<boolean> {
  const scope = projectStore.actionScope();
  if (!scope) return false;
  const prefix = `${target.workspacePath}/${target.type}/${target.sectionPath}/`;
  if (!(await flushIfEditing((candidate) => candidate.startsWith(prefix)))) return false;
  if (!projectStore.isActionCurrent(scope)) return false;
  if (mode === 'all') {
    for (const sessionId of anchoredSessionIds) {
      await pipeline.dispatch('session.reanchor', scoped(scope, {
        sessionId,
        docPath: null,
        workspacePath: target.workspacePath,
      }));
    }
  }
  const opId =
    mode === 'keep-docs'
      ? projectStore.beginMoveTransaction(scope, (candidate) => candidate.startsWith(prefix))
      : null;
  try {
    const result = (await pipeline.dispatch('section.delete', scoped(scope, { ...target, mode }))) as SectionDeleteResult;
    if (mode === 'all') projectStore.forgetDeletedDocuments(scope, prefix.slice(0, -1));
    if (result.moves.length > 0) await projectStore.followMovedDocs(scope, result.moves);
    else await projectStore.rescanScope(scope);
    if (opId) projectStore.settleOp(opId, 'success');
    return true;
  } catch (err) {
    if (opId) projectStore.settleOp(opId, 'failure');
    throw err;
  }
}
