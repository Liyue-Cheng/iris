import { describe, expect, it, vi, afterEach } from 'vitest';
import { UpdateService, type UpdateBackend } from './update-service';
import { isNewerStable } from '@shared/app-update';

function fixture(mode: 'install' | 'manual' | 'disabled' = 'install') {
  const backend: UpdateBackend = {
    check: vi.fn(async () => ({ version: '1.2.0', notes: 'Notes' })),
    download: vi.fn(async (progress) => { progress(50); }), install: vi.fn(),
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
    vi.mocked(backend.check).mockRejectedValueOnce(new Error('offline'));
    await service.check();
    expect(service.get().error).toBe('check');
    await service.check();
    vi.mocked(backend.download).mockRejectedValueOnce(new Error('interrupted'));
    await service.download();
    expect(service.get().error).toBe('download');
    await service.download();
    expect(service.get()).toMatchObject({ phase: 'downloaded', percent: 100, error: undefined });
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
