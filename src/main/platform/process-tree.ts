import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProcessTreeService } from './types';

const execFileAsync = promisify(execFile);

function validateTarget(pid: number): void {
  // Never interpret a missing/invalid child PID as the current POSIX process
  // group; -1 would broadcast to all permitted POSIX processes. Also forbid
  // targeting the shared Electron main process itself.
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) {
    throw new RangeError(`Invalid child process ID: ${pid}`);
  }
}

export function createProcessTreeService(platform: NodeJS.Platform): ProcessTreeService {
  if (platform === 'win32') {
    return { kill: async (pid) => { validateTarget(pid); await execFileAsync('taskkill.exe', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, timeout: 5000 }); } };
  }
  return {
    kill: async (pid) => {
      validateTarget(pid);
      try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { return; } }
      await new Promise((resolve) => setTimeout(resolve, 250));
      try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* exited */ } }
    },
  };
}
