import type {
  ProjectCommandRunResult,
  ProjectSettingsSnapshot,
  ProjectToolbarAction,
} from '@shared/types';
import { pipeline } from '@renderer/cpu';
import { confirmDialog } from '@renderer/components/ui/confirm-dialog';
import { editorStore } from '@renderer/stores/editor-store';
import { projectStore } from '@renderer/stores/project-store';
import { getLastTerminalDims } from '@renderer/stores/session-store';
import { translate } from '@renderer/i18n';

export async function runProjectToolbarAction(
  actionIndex: number,
  action: ProjectToolbarAction,
  snapshot: ProjectSettingsSnapshot,
): Promise<void> {
  // The command belongs to the project whose toolbar was clicked; a switch
  // while the save or trust prompt is pending must not run it elsewhere.
  const scope = projectStore.actionScope();
  if (!scope) return;
  if (!(await editorStore.flushBeforeSwitch('before-external-action'))) return;
  if (!projectStore.isActionCurrent(scope)) return;

  let approveRevision: string | undefined;
  if (!snapshot.trusted) {
    const root = scope.root;
    const approved = await confirmDialog({
      title: translate('projectSettings.trustTitle'),
      message: translate('projectSettings.trustMessage', {
        description: action.description,
        command: action.command,
        root,
        terminal: translate(
          action.terminal === 'iris'
            ? 'projectSettings.irisTerminal'
            : 'projectSettings.systemTerminal',
        ),
      }),
      confirmText: translate('projectSettings.trustAndRun'),
    });
    if (!approved || !projectStore.isActionCurrent(scope)) return;
    approveRevision = snapshot.revision;
  }

  if (action.terminal === 'iris' && !(await projectStore.selectRoot())) return;
  if (!projectStore.isActionCurrent(scope)) return;
  const { cols, rows } = getLastTerminalDims(scope.root, {
    kind: 'root-hub',
  });
  const result = await pipeline.dispatch<
    {
      actionIndex: number;
      revision: string;
      approveRevision?: string;
      cols: number;
      rows: number;
      expectedScope: typeof scope;
    },
    ProjectCommandRunResult
  >('project-command.run', {
    expectedScope: scope,
    actionIndex,
    revision: snapshot.revision,
    ...(approveRevision ? { approveRevision } : {}),
    cols,
    rows,
  });
  if (result.kind === 'iris') await projectStore.activateSession(result.session.id);
}
