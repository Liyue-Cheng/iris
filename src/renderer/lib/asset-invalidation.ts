import { companionAssetPath } from '@shared/layout';
import type { FsIrisChangedEvent, ProjectScope } from '@shared/types';
import { fsEventAffectsPath } from './fs-change';

/** Asset inventory depends on the document, its directory and artifacts.txt. */
export function assetInventoryAffected(
  event: FsIrisChangedEvent,
  docPath: string,
  scope: ProjectScope | null,
): boolean {
  if (!scope || event.projectRoot !== scope.root || event.projectGeneration !== scope.generation) return false;
  if (fsEventAffectsPath(event, docPath)) return true;
  const directory = companionAssetPath(docPath);
  return event.changes.some(({ path }) =>
    path === directory || path.startsWith(`${directory}/`),
  );
}
