/**
 * @file lib/build-check.ts
 * @purpose Ask main whether it runs the same build as this renderer (see
 *   src/shared/build-info.ts) and warn when it does not: a renderer that
 *   hot-reloaded on top of a stale main process can show behavior neither
 *   source version has.
 */
import { CHANNELS } from '@shared/protocol';
import { BUILD_ID, type BuildCheckResult } from '@shared/build-info';
import { translate } from '@renderer/i18n';
import { notify } from '@renderer/stores/notification-store';

export async function checkBuildConsistency(): Promise<void> {
  const result = await window.api.invoke<{ rendererBuildId: string }, BuildCheckResult>(
    CHANNELS.APP_BUILD_CHECK,
    { rendererBuildId: BUILD_ID },
  );
  if (!result.mismatch && result.staleSources.length === 0) return;
  const details = result.mismatch
    ? translate('health.buildMismatchMessage', { renderer: BUILD_ID, main: result.mainBuildId })
    : translate('health.buildStaleMessage', { files: result.staleSources.join(', ') });
  console.warn('[build-check]', details);
  notify({
    dedupeKey: 'build-consistency',
    level: 'error',
    sticky: true,
    title: translate('health.buildMismatch'),
    message: details,
  });
}
