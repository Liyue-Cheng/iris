import type { WindowContext } from './window-context';
import { logger } from './logger';

/** A document reload retires its consumers, while the PTYs and mirrors survive. */
export function detachWindowRenderer(ctx: WindowContext): void {
  ctx.rendererEpoch += 1;
  ctx.outputAttachment = null;
  // Both managers must retire their consumers even if one backend throws.
  // This runs in Electron event callbacks as well as the close path: an error
  // escaping here would reach the process-wide uncaughtException handler.
  for (const detach of [
    () => ctx.terminalSessionManager.detachAllOutputs(),
    () => ctx.agentSessionManager.detachAllTerminalOutputs(),
  ]) {
    try {
      detach();
    } catch (error) {
      logger.warn('window', `renderer detach failed id=${ctx.win.id}`, error);
    }
  }
}

/**
 * did-navigate is a committed, cross-document main-frame navigation. A start
 * event can be followed by preventDefault, stop, or a download with no commit;
 * those attempts must leave the existing document and its consumers intact.
 * Commit fires before the new document's preload IPC is dispatched.
 */
export function wireRendererLifecycle(ctx: WindowContext): void {
  ctx.win.webContents.on('did-navigate', () => detachWindowRenderer(ctx));
}

/** Set before waiting for project-switch or backend cleanup promises. */
export function beginWindowShutdown(ctx: WindowContext): void {
  ctx.closing = true;
  detachWindowRenderer(ctx);
}
