import { CHANNELS, EVENTS } from '@shared/protocol';
import { editorStore } from '@renderer/stores/editor-store';

/** Freeze only a clean renderer; cancellation also invalidates late save replies. */
export function wireQuitHandshake(): () => void {
  let activeRequest: string | undefined;
  const resume = (): void => {
    activeRequest = undefined;
    document.getElementById('root')?.removeAttribute('inert');
  };
  const blockKeys = (event: KeyboardEvent): void => {
    if (document.getElementById('root')?.hasAttribute('inert')) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  window.addEventListener('keydown', blockKeys, true);
  const stopResume = window.api.on(EVENTS.APP_RESUME_AFTER_QUIT, resume);
  const stopFlush = window.api.on<{ requestId: string; freeze?: boolean }>(EVENTS.APP_FLUSH_BEFORE_QUIT, (request) => {
    activeRequest = request.requestId;
    void editorStore.flushBeforeSwitch('before-quit').then((ok) => {
      // Typing during an asynchronous save can leave a newer, unsaved revision.
      const current = editorStore.get();
      const ready = ok && !current?.dirty && !current?.saving;
      if (request.freeze && ready && activeRequest === request.requestId) {
        document.getElementById('root')?.setAttribute('inert', '');
      }
      return window.api.invoke(CHANNELS.APP_FLUSH_DONE, { ok: ready, requestId: request.requestId });
    }).catch(() => {
      // Main's timeout is fail-closed even if the bridge itself has gone away.
      return window.api.invoke(CHANNELS.APP_FLUSH_DONE, { ok: false, requestId: request.requestId }).catch(() => undefined);
    });
  });
  return () => { stopResume(); stopFlush(); window.removeEventListener('keydown', blockKeys, true); resume(); };
}
