/** UI action boundaries for terminal session lifecycle. */
import { pipeline } from '@renderer/cpu';
import {
  getLastTerminalDims,
  sessionStore,
  type TerminalLayoutScope,
} from '@renderer/stores/session-store';
import type { TerminalSessionInfo } from '@shared/types';
import { editorStore } from '@renderer/stores/editor-store';
import { projectStore } from '@renderer/stores/project-store';
import { runProjectAction } from './action-runtime';
import { translate } from '@renderer/i18n';
import { sessionCloseOutcome, type SessionCloseOutcome } from './session-close-outcome';
import { DEFAULT_WORKSPACE_PATH } from '@shared/layout';
import { focusTerminalAfter } from './terminal-focus';

function initialTerminalDims(scope: TerminalLayoutScope): { cols: number; rows: number } {
  return getLastTerminalDims(projectStore.get().scan?.projectRoot, scope);
}

async function performOpenSession(
  docPath: string | null,
  agentId: string,
  workspacePath: string | null | undefined,
  isCurrent: () => boolean,
): Promise<string | undefined> {
  // Flush first so the spawned agent reads the current document bytes.
  if (!(await editorStore.flushBeforeSwitch('before-external-action'))) return;
  if (!isCurrent()) return;
  const navigated = docPath === null
    ? await projectStore.selectRoot()
    : await projectStore.selectDoc(docPath);
  if (!navigated || !isCurrent()) return;
  const scope: TerminalLayoutScope =
    docPath === null ? { kind: 'root-hub' } : { kind: 'doc-right-pane' };
  const { cols, rows } = initialTerminalDims(scope);
  const created = await pipeline.dispatch<
    {
      docPath: string | null;
      workspacePath?: string | null;
      agentId: string;
      cols: number;
      rows: number;
    },
    TerminalSessionInfo
  >('session.open', {
    docPath,
    ...(workspacePath === undefined ? {} : { workspacePath }),
    agentId,
    cols,
    rows,
  });
  return created.id;
}

async function performOpenWorkspaceSession(
  workspacePath: string,
  agentId: string,
  isCurrent: () => boolean,
): Promise<string | undefined> {
  if (!(await editorStore.flushBeforeSwitch('before-external-action'))) return;
  if (!isCurrent()) return;
  const navigated = workspacePath === DEFAULT_WORKSPACE_PATH
    ? await projectStore.selectRoot()
    : await projectStore.selectWorkspace(workspacePath);
  if (!navigated || !isCurrent()) return;
  const scope: TerminalLayoutScope = workspacePath === DEFAULT_WORKSPACE_PATH
    ? { kind: 'root-hub' }
    : { kind: 'workspace-hub', workspacePath };
  const { cols, rows } = initialTerminalDims(scope);
  const created = await pipeline.dispatch<
    {
      docPath: null;
      workspacePath: string;
      agentId: string;
      cols: number;
      rows: number;
    },
    TerminalSessionInfo
  >('session.open', {
    docPath: null,
    workspacePath,
    agentId,
    cols,
    rows,
  });
  return created.id;
}

async function runTerminalAction(
  dedupeKey: string,
  target: string | ((inProject: () => boolean) => Promise<string | undefined>),
  options?: { reveal?: boolean },
): Promise<void> {
  await runProjectAction(
    { title: translate('errors.sessionOpenFailed'), dedupeKey, concurrency: 'independent' },
    (inProject) => focusTerminalAfter(async (current) => {
      // Independent opens may finish in either order. Keep both sessions,
      // but never navigate back to an older one over a newer user gesture.
      const id = typeof target === 'string' ? target : await target(inProject);
      if (!id || !inProject() || !current()) return;
      return await projectStore.activateSession(id, options) ? id : undefined;
    }),
  );
}

/** Let the navigation transaction commit the selection only after it can
 * leave the current view. A refused activation must not change the pane. */
export async function activateTerminalSession(sessionId: string, options?: { reveal?: boolean }): Promise<void> {
  await runTerminalAction(`session:activate:${sessionId}`, sessionId, options);
}

export async function openSession(
  docPath: string | null,
  agentId: string,
  workspacePath?: string | null,
): Promise<void> {
  await runTerminalAction(
    `session:open:${docPath ?? 'root'}:${agentId}`,
    (isCurrent) => performOpenSession(docPath, agentId, workspacePath, isCurrent),
  );
}

export async function openWorkspaceSession(workspacePath: string, agentId: string): Promise<void> {
  await runTerminalAction(
    `session:open:${workspacePath}:${agentId}`,
    (isCurrent) => performOpenWorkspaceSession(workspacePath, agentId, isCurrent),
  );
}

export async function closeSession(sessionId: string): Promise<SessionCloseOutcome> {
  const outcome = await runProjectAction(
    {
      title: translate('errors.sessionCloseFailed'),
      dedupeKey: `session:close:${sessionId}`,
      isRelevant: () => sessionStore.has(sessionId),
    },
    () => pipeline.dispatch('session.close', { sessionId }),
  );
  return sessionCloseOutcome(outcome);
}
