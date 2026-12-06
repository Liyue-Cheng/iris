/** A close transaction belongs to exactly one window. Never quit the app here. */
export function wireWindowClose(options: {
  window: {
    on(event: 'close', listener: (event: { preventDefault(): void }) => void): unknown;
    isDestroyed(): boolean;
    close(): void;
  };
  approved(): boolean;
  blocked(): boolean;
  flush(): Promise<boolean>;
  valid(): boolean;
  confirm(): boolean;
  shutdown(): Promise<void>;
  resume(): void;
  pendingChanged(pending: boolean): void;
  failed(error: unknown): void;
}): void {
  let pending = false;
  let ready = false;
  options.window.on('close', (event) => {
    if (options.approved() || ready) return;
    event.preventDefault();
    if (pending || options.blocked()) return;
    pending = true;
    options.pendingChanged(true);
    void (async () => {
      try {
        // Freeze after saving so edits cannot slip in during backend cleanup.
        if (!await options.flush() || options.window.isDestroyed()) return;
        if (options.blocked() || !options.valid() || !options.confirm()
          || options.window.isDestroyed() || !options.valid()) return;
        await options.shutdown();
        ready = true;
        // The final close can synchronously emit window-all-closed/app.quit.
        // Release the local guard first so the last window can finish quitting.
        pending = false;
        options.pendingChanged(false);
        if (!options.window.isDestroyed()) options.window.close();
      } catch (error) {
        options.failed(error);
      } finally {
        if (pending) {
          pending = false;
          options.pendingChanged(false);
        }
        if (!ready && !options.window.isDestroyed()) options.resume();
      }
    })();
  });
}
