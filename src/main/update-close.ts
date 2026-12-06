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
    // A rejected vote must not resume other windows while their flush is still
    // running: a late successful flush would freeze its renderer after resume.
    const votes = await Promise.allSettled(options.windows.map(async (window) => options.flush(window)));
    for (const vote of votes) if (vote.status === 'rejected') throw vote.reason;
    if (votes.some((vote) => vote.status === 'fulfilled' && !vote.value)
      || !options.unchanged() || !options.confirm() || !options.unchanged()) return false;
    await options.commit();
    committed = true;
    return true;
  } finally {
    if (!committed) options.resume();
  }
}
