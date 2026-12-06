/** Rejection reasons are arbitrary values. Formatting one must never become a
 * second exception inside the process-wide failure handler. */
export function describeError(value: unknown, stack = false): string {
  try {
    if (value instanceof Error) {
      const detail: unknown = stack ? value.stack ?? value.message : value.message;
      if (typeof detail === 'string' && detail) return detail;
    }
    return String(value);
  } catch {
    return 'Unknown error (unprintable rejection reason)';
  }
}
