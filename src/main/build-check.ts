/**
 * @file src/main/build-check.ts
 * @purpose Detect a renderer and main process running different code
 *   (see src/shared/build-info.ts). Results are logged so that a later report
 *   ("the new document did not show up") can be matched to the code that ran.
 */
import { promises as fs } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { BUILD_ID, buildTimeOf, type BuildCheckResult } from '@shared/build-info';
import { logger } from './logger';

/** Source folders bundled into main and preload (renderer hot-reloads itself). */
const MAIN_SIDE_SOURCES = ['src/main', 'src/preload', 'src/shared'];
const MAX_REPORTED = 5;

async function newerFiles(dir: string, since: number, out: string[], limit: number): Promise<void> {
  if (out.length >= limit) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= limit) return;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      await newerFiles(abs, since, out, limit);
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      try {
        if ((await fs.stat(abs)).mtimeMs > since) out.push(abs);
      } catch {
        // vanished: ignore
      }
    }
  }
}

/**
 * Main-side sources modified after this main bundle was built. Only
 * meaningful in development, where `appRoot` is the repository.
 */
export async function findStaleMainSources(appRoot: string, buildId = BUILD_ID): Promise<string[]> {
  const builtAt = buildTimeOf(buildId);
  if (builtAt === null) return [];
  const found: string[] = [];
  for (const dir of MAIN_SIDE_SOURCES) {
    await newerFiles(join(appRoot, dir), builtAt, found, MAX_REPORTED);
  }
  return found.map((abs) => relative(appRoot, abs).split(sep).join('/'));
}

export async function checkRendererBuild(
  rendererBuildId: string,
  options: { dev: boolean; appRoot: string },
): Promise<BuildCheckResult> {
  const mismatch = rendererBuildId !== BUILD_ID;
  const staleSources = options.dev ? await findStaleMainSources(options.appRoot) : [];
  if (mismatch) {
    logger.warn('build', `renderer build ${rendererBuildId} differs from main build ${BUILD_ID}`);
  }
  if (staleSources.length > 0) {
    logger.warn('build', `main process is older than its sources (restart the dev app)`, staleSources);
  }
  if (!mismatch && staleSources.length === 0) {
    logger.info('build', `renderer and main agree on build ${BUILD_ID}`);
  }
  return { mainBuildId: BUILD_ID, mismatch, staleSources };
}
