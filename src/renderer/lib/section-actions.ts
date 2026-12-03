/**
 * Section gestures of the lens tree (layout v2): move a document to another
 * section of the same workspace + type, and rename a section folder.
 *
 * Both are human gestures. Any unsaved draft of an affected document is
 * flushed first (the move renames the file on disk), and afterwards the
 * open editor / collection selection follow the new paths instead of
 * reading the old path's unlink as a deletion.
 */
import type { DocMoveResult, DocType, SectionDeleteMode, SectionDeleteResult } from '@shared/types';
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

export async function moveDocToSection(path: string, sectionPath: string): Promise<boolean> {
  if (!(await flushIfEditing((candidate) => candidate === path))) return false;
  // The left pane shows the drop at once; the rescans below make it exact.
  const previewed = projectStore.previewDocMove(path, sectionPath);
  try {
    const result = (await pipeline.dispatch('doc.move', { path, sectionPath })) as DocMoveResult;
    await projectStore.followMovedDocs(result.moves);
    return true;
  } catch (err) {
    if (previewed) await projectStore.rescan(); // roll the preview back
    reportFailure(`doc-move:${path}`, translate('layout.moveDocumentFailed'), err);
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
  const previewed = projectStore.previewSectionOrder(target);
  try {
    await pipeline.dispatch('section.reorder', target);
    await projectStore.rescan();
    return true;
  } catch (err) {
    if (previewed) await projectStore.rescan();
    reportFailure(
      `section-reorder:${target.workspacePath}|${target.type}|${target.parentPath}`,
      translate('layout.reorderSectionsFailed'),
      err,
    );
    return false;
  }
}

/** Create an empty section; failures propagate to the dialog. */
export async function createSection(target: {
  workspacePath: string;
  type: DocType;
  sectionPath: string;
}): Promise<string> {
  const result = (await pipeline.dispatch('section.create', target)) as { sectionPath: string };
  const scope = projectStore.get().scope;
  if (scope) leftPanePrefs.revealDocument(scope.root, target.workspacePath, target.type, result.sectionPath);
  await projectStore.rescan();
  return result.sectionPath;
}

export async function renameSection(target: {
  workspacePath: string;
  type: DocType;
  sectionPath: string;
  newName: string;
}): Promise<boolean> {
  const prefix = `${target.workspacePath}/${target.type}/${target.sectionPath}/`;
  if (!(await flushIfEditing((candidate) => candidate.startsWith(prefix)))) return false;
  // Failures propagate: the rename dialog shows them inline.
  const result = (await pipeline.dispatch('section.rename', target)) as DocMoveResult & {
    sectionPath: string;
  };
  const scope = projectStore.get().scope;
  if (scope) {
    leftPanePrefs.renameSection(
      scope.root,
      target.workspacePath,
      target.type,
      target.sectionPath,
      result.sectionPath,
    );
  }
  await projectStore.followMovedDocs(result.moves);
  return true;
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
  const prefix = `${target.workspacePath}/${target.type}/${target.sectionPath}/`;
  if (!(await flushIfEditing((candidate) => candidate.startsWith(prefix)))) return false;
  if (mode === 'all') {
    for (const sessionId of anchoredSessionIds) {
      await pipeline.dispatch('session.reanchor', {
        sessionId,
        docPath: null,
        workspacePath: target.workspacePath,
      });
    }
  }
  const result = (await pipeline.dispatch('section.delete', { ...target, mode })) as SectionDeleteResult;
  if (result.moves.length > 0) await projectStore.followMovedDocs(result.moves);
  else await projectStore.rescan();
  return true;
}
