/**
 * Renderer-global type declarations: the preload bridge surface.
 * The preload transports envelopes; the renderer API unwraps them locally.
 */
import type { PreloadBridge, RendererApi } from '@shared/preload-api';

declare global {
  interface Window {
    irisBridge: PreloadBridge;
    api: RendererApi;
  }
}
