/**
 * Imperative UI actions for project lifecycle. The verbs themselves are
 * instructions; this module only sequences UI affordances (folder picker,
 * loading phase, error surface) around pipeline.dispatch.
 */
import { CHANNELS } from '@shared/protocol';
import { pipeline } from '@renderer/cpu';
import { projectStore } from '@renderer/stores/project-store';
import { sessionStore } from '@renderer/stores/session-store';
import { hydrateIrisAgentSessions, irisAgentStore } from '@renderer/stores/iris-agent-store';
import { editorStore } from '@renderer/stores/editor-store';
import { alertDialog, confirmDialog } from '@renderer/components/ui/confirm-dialog';
import { gitStore } from '@renderer/stores/git-store';
import { translate } from '@renderer/i18n';
import { notify } from '@renderer/stores/notification-store';
import type { SoftwarePromptState } from '@shared/types';
import {
  compatibilityMessage,
  hasPendingPromptChanges,
  promptSyncConfirmMessage,
} from './prompt-triage';
import type { ProjectScope } from '@shared/types';
import { healthStore } from '@renderer/stores/health-store';
import { attemptAction, runUserAction } from './action-runtime';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { createProjectRequestTracker } from './project-request';

const promptRequests = createProjectRequestTracker();

async function loadPromptState(scope: ProjectScope): Promise<SoftwarePromptState> {
  return window.api.invoke<
    { expectedScope: ProjectScope },
    SoftwarePromptState
  >(CHANNELS.SOFTWARE_PROMPT_STATE, { expectedScope: scope });
}

function promptRepairable(state: SoftwarePromptState): boolean {
  return state.project.state !== 'conflict' && state.project.state !== 'invalid-settings';
}

function recordPromptHealth(scope: ProjectScope, promptState: SoftwarePromptState): void {
  if (!sameProjectScope(scope, projectScopeState.get())) return;
  // Blocks from a newer Iris are not a fault of this project: they surface
  // as an "update Iris" notice instead of a degraded-health banner.
  const softwareDrift = promptState.entries.filter(
    (entry) => entry.state !== 'ok' && entry.state !== 'newer',
  );
  const projectDrift = promptState.project.entries.filter((entry) => entry.state !== 'synced');
  if (softwareDrift.length === 0 && projectDrift.length === 0 && !promptState.pendingSettingsInit) {
    healthStore.resolve('prompt-projection', scope);
    return;
  }
  const repairable = promptRepairable(promptState);
  const issues = [
    ...softwareDrift.map((entry) => ({
      layer: 'software' as const,
      path: entry.path,
      state: entry.state,
    })),
    ...projectDrift.map((entry) => ({
      layer: 'project' as const,
      path: entry.path,
      state: entry.state,
    })),
  ];
  healthStore.degrade({
    key: 'prompt-projection',
    domain: 'prompt-projection',
    scope,
    cause: {
      domain: 'prompt',
      code: 'PromptNotReady',
      message: translate('errors.promptNotReadyTitle'),
      retryable: repairable,
      details: { repairable, issues },
    },
    // The warning indicator's retry opens the same confirmation as on project open; it
    // never writes prompt files directly.
    ...(repairable ? { retry: () => offerPromptProjectionRepair() } : {}),
  });
}

function notifyCompatibility(scope: ProjectScope, state: SoftwarePromptState): void {
  for (const guide of state.guideProtocols) {
    if (guide.state === 'ok' || guide.state === 'newer') continue;
    notify({
      dedupeKey: `guide-protocol:${guide.id}:${scope.root}`,
      level: 'info',
      scope,
      title: translate('settings.guideProtocolAttention'),
      message: [translate('settings.guideProtocolHelp', { path: guide.path }), guide.error].filter(Boolean).join('\n'),
    });
  }
  const message = compatibilityMessage(state);
  if (!message) return;
  notify({
    dedupeKey: `prompt:newer:${scope.root}`,
    level: 'info',
    sticky: true,
    scope,
    title: translate('settings.compatNewerTitle'),
    message,
  });
}

function canCheckPrompts(scope: ProjectScope): boolean {
  const { scan } = projectStore.get();
  return sameProjectScope(scope, projectScopeState.get()) && !!scan?.hasIris &&
    !scan.layoutError && scan.workspaces.length > 0;
}

async function checkPromptProjection(scope: ProjectScope): Promise<SoftwarePromptState | null> {
  if (!canCheckPrompts(scope)) return null;
  const isCurrent = promptRequests.begin(scope);
  const outcome = await attemptAction(() => loadPromptState(scope));
  if (!isCurrent() || !canCheckPrompts(scope)) return null;
  if (outcome.status === 'ok') {
    recordPromptHealth(scope, outcome.value);
    return outcome.value;
  } else if (outcome.status === 'failed') {
    healthStore.degrade({
      key: 'prompt-projection',
      domain: 'prompt-projection',
      cause: outcome.error,
      scope,
      retry: async () => { await checkPromptProjection(scope); },
    });
  }
  return null;
}

export async function refreshPromptProjectionHealth(): Promise<void> {
  const scope = projectStore.get().scope;
  if (scope) await checkPromptProjection(scope);
}

/**
 * Ask before any prompt write (issue: 实现提示词的版本管理). Lists every file
 * and reason the sync would touch; resolves false when there is nothing to
 * write or the user declines. `only` scopes the dialog to one entry.
 */
export async function confirmPromptSync(state: SoftwarePromptState, only?: string): Promise<boolean> {
  if (!hasPendingPromptChanges(state, only)) return false;
  return confirmDialog({
    title: translate('settings.syncRequiredTitle'),
    message: promptSyncConfirmMessage(state, only),
    confirmText: translate('settings.syncConfirm'),
  });
}

/**
 * Open-time prompt check. Reads only: reports a newer Iris and, when a sync
 * would change entries or settings, asks the user before writing them.
 */
export async function offerPromptProjectionRepair(): Promise<void> {
  const scope = projectStore.get().scope;
  if (!scope) return;
  const promptState = await checkPromptProjection(scope);
  if (!promptState) return;
  const stillCurrent = (): boolean =>
    canCheckPrompts(scope) && !projectScopeState.isSwitching();
  if (!stillCurrent()) return;
  notifyCompatibility(scope, promptState);
  if (!promptRepairable(promptState)) return;
  const confirmed = await confirmPromptSync(promptState);
  if (!confirmed || !stillCurrent()) return;
  await runUserAction(
    {
      title: translate('errors.promptSyncFailed'),
      dedupeKey: 'prompt:sync-all',
      scope,
    },
    async () => {
      await pipeline.dispatch('prompt.sync-all', {});
      await checkPromptProjection(scope);
    },
  );
}

export async function openProject(root: string): Promise<void> {
  const currentRoot = projectStore.get().scan?.projectRoot ?? null;
  const switchingRoot = currentRoot !== null && currentRoot !== root;
  const activeAgentSessions = irisAgentStore.get().sessions;
  if (switchingRoot && (sessionStore.get().sessions.length > 0 || activeAgentSessions.length > 0)) {
    const sessions = sessionStore.get().sessions;
    const live = sessions.filter((session) => session.state !== 'exited').length +
      activeAgentSessions.filter((session) =>
        session.state !== 'idle' && session.state !== 'ready' && session.state !== 'paused').length;
    const confirmed = await confirmDialog({
      title: translate('layout.switchTitle'),
      message: live > 0
        ? translate('layout.switchMessage', { count: sessions.length, live })
        : translate('layout.switchMessageNoneLive', { count: sessions.length + activeAgentSessions.length }),
      confirmText: translate('layout.closeAndSwitch'),
      tone: 'destructive',
    });
    if (!confirmed) return;
  }

  projectStore.markOpening();
  gitStore.reset();
  try {
    await editorStore.flushBeforeProjectSwitch();
    await pipeline.dispatch('project.open', { root });
    await hydrateIrisAgentSessions();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    projectStore.handleOpenFailed(message);
    void alertDialog({ title: translate('layout.switchFailed'), message });
    return;
  }

  try {
    await offerPromptProjectionRepair();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    void alertDialog({ title: translate('settings.syncRequiredTitle'), message });
  }
}

/** Native folder picker → open in THIS window. No-op when the user cancels. */
export async function pickAndOpenProject(): Promise<void> {
  await runUserAction(
    { title: translate('layout.switchFailed'), dedupeKey: 'project:pick-open' },
    async () => {
      const root = await window.api.invoke<undefined, string | null>(CHANNELS.DIALOG_PICK_FOLDER);
      if (root) await openProject(root);
    },
  );
}

/**
 * Open a project in a NEW window (VS Code "Open Folder in New Window"). Main
 * shows the folder picker and creates the window; this window is untouched.
 * Pass a root to skip the picker (e.g. an in-tree "open in new window" gesture).
 */
export async function openProjectInNewWindow(root?: string): Promise<void> {
  await runUserAction(
    { title: translate('layout.switchFailed'), dedupeKey: 'project:open-new-window' },
    () => pipeline.dispatch('window.open-project', root ? { root } : {}),
  );
}
