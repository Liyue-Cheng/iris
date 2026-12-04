/**
 * @file stores/lens-prefs.ts
 * @purpose Shared left-pane controls: Lens uses document titles; Files uses names/paths.
 */
import { useSyncExternalStore } from 'react';

export type LensSort = 'mtime' | 'alpha';

export interface LensPrefs {
  /** 'mtime' = newest first; 'alpha' = display-title A->Z. */
  sort: LensSort;
  /** Lowercased substring; '' = no filter. */
  filter: string;
  /** Whether the filter input row is shown. */
  filterOpen: boolean;
}

let state: LensPrefs = { sort: 'mtime', filter: '', filterOpen: false };
const subscribers = new Set<() => void>();

function setState(patch: Partial<LensPrefs>): void {
  state = { ...state, ...patch };
  subscribers.forEach((cb) => cb());
}

/**
 * The text filter belongs to a project: switching projects must not carry a
 * query over and silently hide the new project's documents (issue
 * 2026-12-02, follow-up finding 9). Sort order stays global.
 */
const filterByProject = new Map<string, Pick<LensPrefs, 'filter' | 'filterOpen'>>();
let projectRoot: string | null = null;

export const lensPrefs = {
  get(): LensPrefs {
    return state;
  },
  /** Save the current project's filter and load (or clear) the next one's. */
  switchProject(root: string | null): void {
    if (root === projectRoot) return;
    if (projectRoot !== null) filterByProject.set(projectRoot, { filter: state.filter, filterOpen: state.filterOpen });
    projectRoot = root;
    const next = (root !== null ? filterByProject.get(root) : undefined) ?? { filter: '', filterOpen: false };
    setState(next);
  },
  toggleSort(): void {
    setState({ sort: state.sort === 'mtime' ? 'alpha' : 'mtime' });
  },
  setFilter(filter: string): void {
    setState({ filter });
  },
  toggleFilter(): void {
    setState({ filterOpen: !state.filterOpen, filter: state.filterOpen ? '' : state.filter });
  },
};

export function useLensPrefs(): LensPrefs {
  return useSyncExternalStore(
    (cb) => {
      subscribers.add(cb);
      return () => {
        subscribers.delete(cb);
      };
    },
    () => state,
  );
}
