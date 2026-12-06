import type { BrowserWindow } from 'electron';
import { logger } from './logger';

/** A window can lose its renderer before its closed event retires listeners.
 * Delivery failure belongs to that window, never to the shared main process. */
export function sendToWindow(window: BrowserWindow, channel: string, payload?: unknown): boolean {
  try {
    if (window.isDestroyed()) return false;
    const contents = window.webContents;
    if (contents.isDestroyed()) return false;
    contents.send(channel, payload);
    return true;
  } catch (error) {
    logger.warn('window', `renderer delivery failed channel=${channel}`, error);
    return false;
  }
}
