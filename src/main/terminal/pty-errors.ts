import type { IPty } from 'node-pty';

interface ErrorStream {
  on(event: 'error', listener: (error: Error & { code?: string }) => void): unknown;
}

/** node-pty 1.1 exposes socket errors through its legacy EventEmitter API,
 * outside IPty's typings. Its Windows input pipe is a separate stream. */
export function observePtyErrors(pty: IPty, onError: (error: Error) => void): void {
  const native = pty as IPty & Partial<ErrorStream> & { _agent?: { inSocket?: Partial<ErrorStream> } };
  let reported = false;
  const report = (error: Error & { code?: string }): void => {
    if (reported) return;
    reported = true;
    onError(error);
  };
  if (typeof native.on === 'function') {
    native.on('error', (error) => {
      // Match node-pty's expected output-pipe events: EAGAIN is retryable and
      // EIO/errno 5 indicate the normal end of a terminal on Unix/Windows.
      if (/EAGAIN|EIO|errno 5/.test(error.code ?? '')) return;
      report(error);
    });
  }
  const input = native._agent?.inSocket;
  if (typeof input?.on === 'function') input.on('error', report);
  // Keep these listeners for the stream's entire lifetime. Removing them at
  // onExit re-exposes errors from late pipe teardown to uncaughtException.
}
