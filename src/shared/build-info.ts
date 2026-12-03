/**
 * @file shared/build-info.ts
 * @purpose Identify the build a process runs. electron-vite injects one
 *   `__IRIS_BUILD_ID__` (`<ISO build time>/<git short sha>`) into main,
 *   preload and renderer from a single config evaluation, so in a correct
 *   install all three agree. Main compares the renderer's id with its own and,
 *   in development, checks whether main-side sources changed after main was
 *   built — `electron-vite dev` hot-reloads only the renderer
 *   (issue 2026-12-02 新建文档扫描不到的潜在问题).
 */
declare const __IRIS_BUILD_ID__: string | undefined;

export const BUILD_ID: string =
  typeof __IRIS_BUILD_ID__ === 'string' ? __IRIS_BUILD_ID__ : 'unbuilt';

/** Build time encoded in a build id, or null when it carries none. */
export function buildTimeOf(id: string): number | null {
  const time = Date.parse(id.split('/')[0] ?? '');
  return Number.isFinite(time) ? time : null;
}

export interface BuildCheckResult {
  mainBuildId: string;
  /** Renderer and main were built from different config evaluations. */
  mismatch: boolean;
  /** Development only: main/preload/shared sources newer than the main build. */
  staleSources: string[];
}
