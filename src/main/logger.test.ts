import { afterEach, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => ({ appendFileSync: vi.fn() }));
vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('node:fs', () => ({
  appendFileSync: files.appendFileSync,
  mkdirSync: vi.fn(),
  statSync: vi.fn(() => ({ size: 0 })),
}));
vi.mock('./atomic-write', () => ({ rotateFileOnce: vi.fn() }));

const originalListeners = new Map([process.stdout, process.stderr].map((stream) => [stream, stream.listeners('error')]));
afterEach(() => {
  vi.restoreAllMocks();
  for (const [stream, originals] of originalListeners) {
    for (const listener of stream.listeners('error')) {
      if (!originals.includes(listener)) stream.off('error', listener as (error: Error) => void);
    }
  }
});

it('continues recording file logs after the launcher stdout pipe breaks', async () => {
  const { logger } = await import('./logger');
  vi.spyOn(console, 'log').mockImplementation(() => {
    throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
  });

  expect(() => logger.info('window', 'closing window A')).not.toThrow();
  expect(() => logger.info('window', 'window B remains open')).not.toThrow();

  const lines = files.appendFileSync.mock.calls.map((call) => call[1] as string);
  expect(lines).toHaveLength(3);
  expect(lines[0]).toContain('stdout unavailable; continuing with file logging');
  expect(lines[1]).toContain('[info] [window] closing window A');
  expect(lines[2]).toContain('[info] [window] window B remains open');
  expect(console.log).toHaveBeenCalledTimes(1);
});
