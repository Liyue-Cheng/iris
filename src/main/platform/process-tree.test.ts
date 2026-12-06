import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
import { execFile } from 'node:child_process';
import { createProcessTreeService } from './process-tree';

afterEach(() => vi.restoreAllMocks());

describe('process-tree target validation', () => {
  it.each(['win32', 'linux', 'darwin'] as const)('rejects invalid and own-process targets on %s before any OS call', async (platform) => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const service = createProcessTreeService(platform);
    for (const pid of [0, 1, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, process.pid]) {
      await expect(service.kill(pid)).rejects.toThrow('Invalid child process ID');
    }
    expect(kill).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });
});
