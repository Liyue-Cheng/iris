import type {
  QuickAccessChildIdentity,
  DirectoryListing,
  QuickAccessMove,
  PathListEntry,
  QuickAccessIdentity,
} from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { pipeline } from '@renderer/cpu';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { runProjectAction } from './action-runtime';
import { translate } from '@renderer/i18n';

export function quickAccessIdentity(
  workspacePath: string,
  entry: Pick<PathListEntry, 'storedPath' | 'line'>,
): QuickAccessIdentity {
  return { workspacePath, storedPath: entry.storedPath, line: entry.line };
}

export async function addQuickAccessPath(
  workspacePath: string,
  targetPath: string,
): Promise<PathListEntry> {
  return pipeline.dispatch('quick-access.add', { workspacePath, targetPath }) as Promise<PathListEntry>;
}

export async function removeQuickAccessPath(identity: QuickAccessIdentity): Promise<void> {
  await pipeline.dispatch('quick-access.remove', identity);
}

export async function moveQuickAccessPath(request: QuickAccessMove): Promise<void> {
  await pipeline.dispatch('quick-access.move', request);
}

export async function listQuickAccessDir(identity: QuickAccessChildIdentity): Promise<DirectoryListing> {
  const scope = projectScopeState.get();
  if (!scope) throw new Error('[quick-access:list-dir] no active project scope');
  const result = await window.api.invoke<
    QuickAccessChildIdentity & { expectedScope: typeof scope },
    DirectoryListing
  >(CHANNELS.QUICK_ACCESS_LIST_DIR, { ...identity, expectedScope: scope });
  if (!sameProjectScope(scope, projectScopeState.get())) {
    throw new Error('[quick-access:list-dir] stale project response');
  }
  return result;
}

export async function openQuickAccessPath(identity: QuickAccessIdentity | QuickAccessChildIdentity): Promise<void> {
  await runProjectAction(
    { title: translate('errors.shellOpenFailed'), dedupeKey: `quick-access:open:${identity.workspacePath}:${identity.line}:${'childPath' in identity ? identity.childPath : ''}` },
    () => pipeline.dispatch('shell.open-quick-access', identity),
  );
}

export async function revealQuickAccessPath(identity: QuickAccessIdentity | QuickAccessChildIdentity): Promise<void> {
  await runProjectAction(
    { title: translate('errors.shellRevealFailed'), dedupeKey: `quick-access:reveal:${identity.workspacePath}:${identity.line}:${'childPath' in identity ? identity.childPath : ''}` },
    () => pipeline.dispatch('shell.reveal-quick-access', identity),
  );
}

export async function pickQuickAccessPath(kind: 'file' | 'directory'): Promise<string | null> {
  return window.api.invoke<{ kind: typeof kind }, string | null>(
    CHANNELS.DIALOG_PICK_QUICK_ACCESS_PATH,
    { kind },
  );
}
