import type { FsIrisChangedEvent } from '@shared/types';

/** Directory replacements may arrive without individual child-file events. */
export function fsEventAffectsPath(event: FsIrisChangedEvent, path: string): boolean {
  return Boolean(event.resync) || event.changes.some((change) =>
    change.path === path ||
    ((change.kind === 'addDir' || change.kind === 'unlinkDir') &&
      path.startsWith(`${change.path.replace(/\/+$/, '')}/`)),
  );
}
