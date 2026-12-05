/** Values and functions that can safely cross Electron's contextBridge. */
export interface PreloadBridge {
  platform: string;
  /** Keep application failures in their data envelope until they reach the renderer. */
  invoke<P>(channel: string, payload?: P, context?: { correlationId?: string }): Promise<unknown>;
  on<P>(channel: string, handler: (payload: P) => void): () => void;
  /** Resolve the absolute path of a File supplied by an OS drag event. */
  getPathForFile(file: File): string;
  /** Windows build number for xterm windowsPty; null off-Windows. */
  windowsBuild: number | null;
}

export interface RendererApi extends Omit<PreloadBridge, 'invoke'> {
  invoke<P, R>(channel: string, payload?: P, context?: { correlationId?: string }): Promise<R>;
}
