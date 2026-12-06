/** A failed vote leaves every participant alive. Cleanup starts only after all
 * renderers have flushed and frozen, and the user has accepted session loss. */
export async function prepareUpdateClose<T>(options: {
  windows: readonly T[];
  flush: (window: T) => Promise<boolean>;
  unchanged: () => boolean;
  confirm: () => boolean;
  commit: () => Promise<void>;
  resume: () => void;
}): Promise<boolean> {
  let committed = false;
  try {
    const votes = await Promise.all(options.windows.map(options.flush));
    if (votes.some((vote) => !vote) || !options.unchanged() || !options.confirm()) return false;
    await options.commit();
    committed = true;
    return true;
  } finally {
    if (!committed) options.resume();
  }
}
