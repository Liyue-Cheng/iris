/**
 * @file src/preload/index.ts
 * @purpose Preload bridge: expose whitelisted IPC capabilities to the
 *   renderer as window.irisBridge. The thinnest possible bridge — no business
 *   logic, no direct ipcRenderer exposure.
 *
 * contextIsolation is on; sandbox is off (ESM preload, see main/index.ts).
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { platform, release } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { IpcRequest, IpcRequestMeta } from '@shared/app-error';
import type { PreloadBridge } from '@shared/preload-api';

/**
 * Windows build number (e.g. 22621), null elsewhere. @xterm/xterm 6.x's
 * windowsPty option needs it to pick the right ConPTY workaround branch
 * (>= 21376 modern reflow, else compat). Preload is the earliest sync spot
 * to read os — the Terminal constructor reads window.api.windowsBuild
 * without an IPC round trip (Marina's approach).
 */
const windowsBuild = ((): number | null => {
  if (platform() !== 'win32') return null;
  const parts = release().split('.');
  if (parts.length < 3) return null;
  const n = Number.parseInt(parts[2] ?? '0', 10);
  return Number.isFinite(n) && n > 0 ? n : null;
})();

/** Invoke a main-process handler. Channel names from @shared/protocol. */
async function invoke<P>(
  channel: string,
  payload?: P,
  context?: { correlationId?: string },
): Promise<unknown> {
  const meta: IpcRequestMeta = { requestId: randomUUID() };
  if (context?.correlationId) meta.correlationId = context.correlationId;
  const request: IpcRequest<P | undefined> = { meta, payload };
  // Error instances lose their custom fields across contextBridge. Forward
  // the envelope as data; the renderer reconstructs errors in its own world.
  return ipcRenderer.invoke(channel, request);
}

/** Subscribe to a main → renderer event. Returns an unsubscribe fn. */
function on<P>(channel: string, handler: (payload: P) => void): () => void {
  const wrapped = (_event: unknown, payload: P): void => handler(payload);
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.off(channel, wrapped);
  };
}

/** Resolve an OS-backed DOM File without exposing Node or Electron APIs. */
function getPathForFile(file: File): string {
  return webUtils.getPathForFile(file);
}

const bridge = {
  platform: platform(),
  invoke,
  on,
  getPathForFile,
  windowsBuild,
} satisfies PreloadBridge;

contextBridge.exposeInMainWorld('irisBridge', bridge);
