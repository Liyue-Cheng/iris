import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  build: 'dev' as 'dev' | 'portable' | 'installed', fetch: vi.fn(), native: vi.fn(),
}));
vi.mock('electron', () => ({ app: { getVersion: () => '1.0.0' }, net: { fetch: mocks.fetch } }));
vi.mock('electron-updater', () => ({
  default: { NsisUpdater: mocks.native },
  CancellationToken: class { cancel(): void { /* no-op in tests */ } },
}));
vi.mock('./build-type', () => ({ getBuildType: () => mocks.build }));
vi.mock('./logger', () => ({ logger: { warn: vi.fn() } }));
import { createAppUpdater, releaseFromGithub, updateMode } from './app-updater';

beforeEach(() => { vi.clearAllMocks(); mocks.build = 'dev'; });
it.each([
  ['dev', 'win32', 'disabled'], ['portable', 'win32', 'manual'], ['installed', 'win32', 'install'],
  ['installed', 'darwin', 'manual'], ['installed', 'linux', 'manual'],
] as const)('routes %s on %s to %s', (build, platform, mode) => expect(updateMode(build, platform)).toBe(mode));
it('rejects draft and prerelease GitHub responses', () => {
  const release = { draft: false, prerelease: false, tag_name: 'v1.2.0', body: 'notes' };
  expect(releaseFromGithub(release)).toEqual({ version: '1.2.0', notes: 'notes' });
  expect(releaseFromGithub({ ...release, draft: true })).toBeNull();
  expect(releaseFromGithub({ ...release, prerelease: true })).toBeNull();
  expect(() => releaseFromGithub('bad')).toThrow();
});
it('manual builds use the fixed public release endpoint and never create an installer', async () => {
  mocks.build = 'portable';
  mocks.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({
    draft: false, prerelease: false, tag_name: 'v1.1.0', body: 'Update',
  }) });
  const service = createAppUpdater(vi.fn(), vi.fn(), vi.fn());
  await service.check();
  expect(service.get()).toMatchObject({ phase: 'available', version: '1.1.0' });
  expect(mocks.fetch).toHaveBeenCalledWith('https://api.github.com/repos/Liyue-Cheng/iris/releases/latest', expect.anything());
  expect(mocks.native).not.toHaveBeenCalled();
});
it('development builds never construct an installer or fetch releases', async () => {
  const service = createAppUpdater(vi.fn(), vi.fn(), vi.fn());
  await service.check();
  expect(mocks.native).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled();
});
it('manual network failures can be retried', async () => {
  mocks.build = 'portable';
  mocks.fetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: false, status: 404 });
  const service = createAppUpdater(vi.fn(), vi.fn(), vi.fn());
  await service.check(); expect(service.get().error).toBe('offline');
  await service.check(); expect(service.get().phase).toBe('current');
});

it.runIf(process.platform === 'win32')('keeps native downloads and ordinary-quit installation opt-in', async () => {
  mocks.build = 'installed';
  const native = {
    on: vi.fn(), off: vi.fn(), checkForUpdates: vi.fn(async () => ({
      isUpdateAvailable: true, updateInfo: { version: '1.1.0', releaseNotes: 'notes' },
    })),
    downloadUpdate: vi.fn(async () => []), quitAndInstall: vi.fn(),
    autoDownload: true, autoInstallOnAppQuit: true, autoRunAppAfterInstall: true,
    allowPrerelease: true, allowDowngrade: true,
  };
  mocks.native.mockImplementation(function () { return native; });
  const prepare = vi.fn(async () => true);
  const service = createAppUpdater(vi.fn(), prepare, vi.fn());
  expect(native).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: false,
    autoRunAppAfterInstall: false, allowPrerelease: false, allowDowngrade: false });
  await service.check();
  expect(native.downloadUpdate).not.toHaveBeenCalled();
  await service.download();
  expect(native.quitAndInstall).not.toHaveBeenCalled();
  await service.install(); await service.install();
  expect(prepare).toHaveBeenCalledOnce();
  expect(native.quitAndInstall).toHaveBeenCalledExactlyOnceWith(false, false);
});

it.runIf(process.platform === 'win32').each(['throw', 'event'] as const)(
  'resumes the application when native installation fails via %s', async (failure) => {
    mocks.build = 'installed';
    let emitError!: (error: Error) => void;
    const native = {
      on: vi.fn((event: string, listener: (error: Error) => void) => {
        if (event === 'error') emitError = listener;
      }),
      off: vi.fn(),
      checkForUpdates: vi.fn(async () => ({
        isUpdateAvailable: true, updateInfo: { version: '1.1.0', releaseNotes: 'notes' },
      })),
      downloadUpdate: vi.fn(async () => []),
      quitAndInstall: vi.fn(() => {
        const error = new Error('installer unavailable');
        if (failure === 'throw') throw error;
        emitError(error);
      }),
    };
    mocks.native.mockImplementation(function () { return native; });
    const resume = vi.fn();
    const service = createAppUpdater(vi.fn(), async () => true, resume);
    await service.check();
    await service.download();
    await service.install();
    expect(resume).toHaveBeenCalledOnce();
    expect(service.get()).toMatchObject({ phase: 'downloaded', error: 'install' });
  },
);
