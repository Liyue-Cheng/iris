import { CHANNELS } from '@shared/protocol';
import type {
  ProjectCommandConfirmation,
  ProjectCommandRunResult,
  ProjectSettingsSnapshot,
  ProjectToolbarAction,
} from '@shared/types';
import { pipeline } from '@renderer/cpu';
import { alertDialog } from '@renderer/components/ui/confirm-dialog';
import { commandConfirmDialog } from '@renderer/components/ui/command-confirm-dialog';
import { editorStore } from '@renderer/stores/editor-store';
import { projectStore } from '@renderer/stores/project-store';
import { projectSettingsStore } from '@renderer/stores/project-settings-store';
import { getLastTerminalDims, sessionStore } from '@renderer/stores/session-store';
import { translate } from '@renderer/i18n';
import { focusTerminalAfter } from './terminal-focus';

export async function runProjectToolbarAction(
  actionIndex: number,
  action: ProjectToolbarAction,
  snapshot: ProjectSettingsSnapshot,
): Promise<void> {
  // The command belongs to the project whose toolbar was clicked; a switch
  // while the save or confirmation prompt is pending must not run it elsewhere.
  const scope = projectStore.actionScope();
  if (!scope) return;
  if (!(await editorStore.flushBeforeSwitch('before-external-action'))) return;
  if (!projectStore.isActionCurrent(scope)) return;

  const previous = action.onRepeat === 'restart' && action.id
    ? sessionStore.get().sessions.find(s => s.projectRoot === scope.root &&
      s.projectGeneration === scope.generation && s.toolbarCommand?.id === action.id)
    : undefined;
  const trust = snapshot.commandTrust[actionIndex];
  if (!trust) throw new Error(translate('projectSettings.runChanged'));
  const identity = {
    expectedScope: scope,
    actionIndex,
    ...(action.id && { actionId: action.id }),
    ...(action.onRepeat === 'restart' ? { previousSessionId: previous?.id ?? null } : {}),
    digest: trust.digest,
  };
  // Replacing a run started from a different command is confirmed on its own.
  const replacesOther = !!previous?.toolbarCommand && previous.state !== 'exited' &&
    previous.toolbarCommand.command !== action.command;
  let token: string | undefined;
  let remember = false;
  if (!trust.remembered || replacesOther) {
    // The main process rereads the command from disk; the dialog shows that.
    const confirmation = await window.api.invoke<typeof identity, ProjectCommandConfirmation>(
      CHANNELS.PROJECT_COMMAND_PREPARE, identity,
    ).catch((err: unknown) => {
      // The toolbar showed a command that is no longer on disk; show the current one.
      void projectSettingsStore.refresh(scope);
      throw err;
    });
    if (!projectStore.isActionCurrent(scope)) return;
    const answer = await commandConfirmDialog(confirmation);
    if (answer === 'cancel' || !projectStore.isActionCurrent(scope)) return;
    token = confirmation.token;
    remember = answer === 'remember';
  }

  if (action.terminal === 'iris' && !(await projectStore.selectRoot())) return;
  if (!projectStore.isActionCurrent(scope)) return;
  const { cols, rows } = getLastTerminalDims(scope.root, {
    kind: 'root-hub',
  });
  const dispatch = async (): Promise<ProjectCommandRunResult> => {
    const result = await pipeline.dispatch<
      typeof identity & { token?: string; remember?: boolean; cols: number; rows: number },
      ProjectCommandRunResult
    >('project-command.run', { ...identity, ...(token ? { token, remember } : {}), cols, rows });
    if (result.rememberFailed) {
      // Never rerun a command just to retry saving its authorization.
      void alertDialog({
        title: translate('projectSettings.rememberFailedTitle'),
        message: translate('projectSettings.rememberFailed'),
        tone: 'default',
      });
    }
    return result;
  };
  if (action.terminal === 'system') {
    await dispatch();
    return;
  }
  await focusTerminalAfter(async (current) => {
    const result = await dispatch();
    if (result.kind !== 'iris' || !projectStore.isActionCurrent(scope) || !current()) return;
    return await projectStore.activateSession(result.session.id) ? result.session.id : undefined;
  });
}
