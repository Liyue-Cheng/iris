import { app, net } from 'electron';
import electronUpdater, { CancellationToken } from 'electron-updater';
import type { AppUpdateState } from '@shared/app-update';
import { getBuildType } from './build-type';
import { logger } from './logger';
import { UpdateService, type UpdateBackend, type UpdateProgress, type UpdateRelease } from './update-service';

export function updateMode(build: 'dev' | 'portable' | 'installed', platform: string): AppUpdateState['mode'] {
  return build === 'dev' ? 'disabled' : platform === 'win32' && build === 'installed' ? 'install' : 'manual';
}

export function releaseFromGithub(value: unknown): UpdateRelease | null {
  if (!value || typeof value !== 'object') throw new Error('Invalid release response');
  const release = value as Record<string, unknown>;
  if (release.draft !== false || release.prerelease !== false) return null;
  if (typeof release.tag_name !== 'string') throw new Error('Missing release tag');
  return { version: release.tag_name.replace(/^v/, ''), notes: typeof release.body === 'string' ? release.body.slice(0, 100_000) : '' };
}

export function createAppUpdater(
  publish: (state: AppUpdateState) => void,
  prepareInstall: () => Promise<boolean>,
  onInstallError: () => void,
): UpdateService {
  const build = getBuildType();
  const mode = updateMode(build, process.platform);
  // Do not construct a native platform updater for manual-only platforms.
  const native = mode === 'install' ? new electronUpdater.NsisUpdater() : null;
  let service: UpdateService;
  if (native) {
    native.autoDownload = false;
    native.autoInstallOnAppQuit = false;
    native.autoRunAppAfterInstall = false;
    native.allowPrerelease = false;
    native.allowDowngrade = false;
    native.on('error', (error) => {
      logger.warn('updater', 'Update failed', error);
      if (service.get().phase === 'installing') {
        onInstallError();
        service.installFailed();
      }
    });
  }
  let downloadToken: CancellationToken | null = null;
  const backend: UpdateBackend = {
    async check() {
      if (native) {
        const result = await native.checkForUpdates();
        if (!result || !result.isUpdateAvailable) return null;
        const notes = result.updateInfo.releaseNotes;
        return {
          version: result.updateInfo.version,
          notes: typeof notes === 'string' ? notes : (notes ?? []).map((note) => note.note ?? '').join('\n\n'),
        };
      }
      const response = await net.fetch('https://api.github.com/repos/Liyue-Cheng/iris/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`GitHub release check: ${response.status}`);
      return releaseFromGithub(await response.json());
    },
    async download(progress) {
      if (!native) throw new Error('Manual updates only');
      const token = new CancellationToken();
      downloadToken = token;
      const listener = (event: UpdateProgress): void => progress(event);
      native.on('download-progress', listener);
      try { await native.downloadUpdate(token); }
      finally { native.off('download-progress', listener); downloadToken = null; }
    },
    cancel() { downloadToken?.cancel(); },
    install() {
      if (!native) throw new Error('Manual updates only');
      try { native.quitAndInstall(false, false); }
      catch (error) { onInstallError(); throw error; }
    },
  };
  service = new UpdateService(mode, app.getVersion(), backend, publish, prepareInstall);
  return service;
}
