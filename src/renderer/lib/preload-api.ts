import { isIpcResult, RemoteAppError } from '@shared/app-error';
import type { RendererApi } from '@shared/preload-api';

// Import before application modules so all consumers keep the same window.api
// contract. Error reconstruction must happen AFTER crossing contextBridge.
const bridge = window.irisBridge;
const api: RendererApi = {
  platform: bridge.platform,
  async invoke<P, R>(channel: string, payload?: P, context?: { correlationId?: string }): Promise<R> {
    const result = await bridge.invoke(channel, payload, context);
    if (!isIpcResult(result)) {
      throw new Error(`[preload] Invalid IPC result envelope for ${channel}`);
    }
    if (!result.ok) throw new RemoteAppError(result.error);
    return result.value as R;
  },
  on: bridge.on,
  getPathForFile: bridge.getPathForFile,
  windowsBuild: bridge.windowsBuild,
};

window.api = Object.freeze(api);
