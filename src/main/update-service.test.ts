import { describe, expect, it, vi, afterEach } from 'vitest';
import { UpdateService, type UpdateBackend } from './update-service';
import { isNewerStable } from '@shared/app-update';

function fixture(mode: 'install' | 'manual' | 'disabled' = 'install') {
  const backend: UpdateBackend = {
    check: vi.fn(async () => ({ version: '1.2.0', notes: 'Notes' })),
    download: vi.fn(async (progress) => { progress({ percent: 50, transferred: 1024, total: 2048, bytesPerSecond: 512 }); }),
    cancel: vi.fn(), install: vi.fn(),
  };
  const publish = vi.fn();
  const prepare = vi.fn(async () => true);
  const service = new UpdateService(mode, '1.1.0', backend, publish, prepare);
  return { backend, publish, prepare, service };
}

afterEach(() => vi.useRealTimers());
describe('stable channel', () => {
  it.each([
    ['1.2.0', '1.1.0', true], ['v1.2.0', '1.1.0', true], ['1.10.0', '1.9.0', true],
    ['1.2.0-beta.1', '1.1.0', false], ['1.1.0', '1.1.0', false],
    ['1.0.0', '1.1.0', false], ['nonsense', '1.1.0', false], ['1.1.0', '1.1.0-beta.1', true],
  ])('%s > %s = %s', (next, current, expected) => expect(isNewerStable(next, current)).toBe(expected));
});

describe('update service', () => {
  it.each([407, 429])('retries HTTP %s downloads without another release check', async status => {
    const { service, backend } = fixture();
    vi.mocked(backend.download).mockRejectedValueOnce(new Error(`Cannot download setup.exe, status ${status}`));
    await service.check();
    await service.download();
    expect(service.get().phase).toBe('error');
    await service.download();
    expect(backend.check).toHaveBeenCalledOnce();
    expect(backend.download).toHaveBeenCalledTimes(2);
    expect(service.get()).toMatchObject({ phase: 'downloaded', error: undefined });
  });

  it('retains the download and clears the error when retrying a failed installation', async () => {
    const { service, backend } = fixture();
    vi.mocked(backend.install).mockImplementationOnce(() => { throw new Error('Installer failed'); });
    await service.check(); await service.download(); await service.install();
    expect(service.get()).toMatchObject({ phase: 'downloaded', error: 'install' });
    await service.install();
    expect(backend.download).toHaveBeenCalledOnce();
    expect(backend.install).toHaveBeenCalledTimes(2);
    expect(service.get()).toMatchObject({ phase: 'installing', error: undefined });
  });
  it('checks without downloading; installs only after explicit download and approval', async () => {
    const { service, backend, prepare } = fixture();
    await service.install();
    expect(prepare).not.toHaveBeenCalled();
    await service.check();
    expect(service.get().phase).toBe('available');
    expect(backend.download).not.toHaveBeenCalled();
    await service.download();
    expect(service.get().phase).toBe('downloaded');
    expect(backend.install).not.toHaveBeenCalled();
    await service.install();
    expect(prepare).toHaveBeenCalledOnce();
    expect(backend.install).toHaveBeenCalledOnce();
  });
  it('retains the downloaded update on canceled close and allows another attempt', async () => {
    const { service, backend, prepare } = fixture();
    await service.check(); await service.download();
    prepare.mockResolvedValueOnce(false);
    await service.install();
    expect(service.get()).toMatchObject({ phase: 'downloaded', installCanceled: true });
    expect(backend.install).not.toHaveBeenCalled();
    await service.check(); // background checking must not discard the download
    await service.install();
    expect(backend.download).toHaveBeenCalledOnce();
    expect(backend.install).toHaveBeenCalledOnce();
  });
  it('serializes simultaneous window requests', async () => {
    const { service, backend } = fixture();
    let finish!: () => void;
    vi.mocked(backend.check).mockImplementation(async () => {
      await new Promise<void>((resolve) => { finish = resolve; });
      return { version: '1.2.0', notes: '' };
    });
    const first = service.check();
    await service.check();
    expect(backend.check).toHaveBeenCalledOnce();
    finish(); await first;
    let downloaded!: () => void;
    vi.mocked(backend.download).mockImplementation(() => new Promise((resolve) => { downloaded = resolve; }));
    const download = service.download();
    await service.download(); await service.install();
    expect(backend.download).toHaveBeenCalledOnce();
    expect(backend.install).not.toHaveBeenCalled();
    downloaded(); await download;
  });
  it('retries failed checks and interrupted downloads', async () => {
    const { service, backend } = fixture();
    vi.mocked(backend.check).mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND github.com'));
    await service.check();
    expect(service.get()).toMatchObject({ phase: 'error', error: 'offline' });
    expect(service.get().lastCheckedAt).toBeTypeOf('number');
    await service.check();
    expect(service.get().phase).toBe('available');
    vi.mocked(backend.download).mockRejectedValueOnce(new Error('interrupted'));
    await service.download();
    expect(service.get().error).toBe('downloadNetwork');
    await service.download();
    expect(service.get()).toMatchObject({ phase: 'downloaded', percent: 100, error: undefined });
  });
  it('reports a missing release manifest as a publisher problem, not a network failure', async () => {
    const { service, backend } = fixture();
    vi.mocked(backend.check).mockRejectedValue(
      new Error('Cannot find latest.yml in the latest release artifacts (https://github.com/Liyue-Cheng/iris/releases/download/v0.1.11/latest.yml): HttpError: 404'),
    );
    await service.check();
    expect(service.get()).toMatchObject({ phase: 'error', error: 'sourceMissing' });
  });
  it('cancel leaves the update available and keeps it out of the error state', async () => {
    const { service, backend } = fixture();
    await service.check();
    let fail!: (error: Error) => void;
    vi.mocked(backend.download).mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    const pending = service.download();
    expect(service.get().phase).toBe('downloading');
    service.cancelDownload();
    expect(backend.cancel).toHaveBeenCalledOnce();
    fail(new Error('Cancelled'));
    await pending;
    expect(service.get()).toMatchObject({ phase: 'available', error: undefined });
    expect(service.get().percent).toBeUndefined();
    expect(backend.install).not.toHaveBeenCalled();
  });
  it('only accepts a cancel request while a download is running', async () => {
    const { service, backend } = fixture();
    service.cancelDownload();
    await service.check();
    service.cancelDownload();
    expect(backend.cancel).not.toHaveBeenCalled();
  });
  it('manual builds check but never download or install', async () => {
    const { service, backend } = fixture('manual');
    await service.check(); await service.download(); await service.install();
    expect(service.get().phase).toBe('available');
    expect(backend.download).not.toHaveBeenCalled(); expect(backend.install).not.toHaveBeenCalled();
  });
  it('development builds never contact the release service', async () => {
    vi.useFakeTimers();
    const { service, backend } = fixture('disabled');
    service.schedule(true);
    await service.check(); await service.download(); await service.install();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(backend.check).not.toHaveBeenCalled();
  });
  it('turning background checks off cancels future checks', async () => {
    vi.useFakeTimers();
    const { service, backend } = fixture();
    service.schedule(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(backend.check).toHaveBeenCalledOnce();
    service.schedule(false);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(backend.check).toHaveBeenCalledOnce();
  });
});
