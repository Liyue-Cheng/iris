/**
 * Section gestures of the lens tree (layout v2): move a document to another
 * section of the same workspace + type, and rename a section folder.
 *
 * Both are human gestures. Any unsaved draft of an affected document is
 * flushed first (the move renames the file on disk), and afterwards the
 * open editor / collection selection follow the new paths instead of
 * reading the old path's unlink as a deletion.
 */
import type { DocMoveResult, DocType } from '@shared/types';
import { pipeline } from '@renderer/cpu';
import { editorStore } from '@renderer/stores/editor-store';
import { projectStore } from '@renderer/stores/project-store';
import { notify } from '@renderer/stores/notification-store';
import { leftPanePrefs } from './left-pane-prefs';
import { translate } from '@renderer/i18n';

/** A lens-tree document drag in flight (dragover cannot read DataTransfer). */
export interface LensDocDrag {
  path: string;
  workspacePath: string;
  type: DocType;
  sectionPath: string;
}

let activeDrag: LensDocDrag | null = null;

export function beginLensDocDrag(drag: LensDocDrag): void {
  activeDrag = drag;
}

export function endLensDocDrag(): void {
  activeDrag = null;
}

/** The drag, when it may drop into this workspace + type at another section. */
export function droppableLensDrag(
  workspacePath: string,
  type: DocType,
  sectionPath: string,
): LensDocDrag | null {
  if (!activeDrag) return null;
  if (activeDrag.workspacePath !== workspacePath || activeDrag.type !== type) return null;
  if (activeDrag.sectionPath === sectionPath) return null;
  return activeDrag;
}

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
  try {
    const result = (await pipeline.dispatch('doc.move', { path, sectionPath })) as DocMoveResult;
    await projectStore.followMovedDocs(result.moves);
    return true;
  } catch (err) {
    reportFailure(`doc-move:${path}`, translate('layout.moveDocumentFailed'), err);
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
