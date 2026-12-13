import { execFile, fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import type { ProcessTreeService } from './types';

const execFileAsync = promisify(execFile);

// Use node-pty's own console helper in a separate process. The console can
// include grandchildren (e.g. npm → node) that outlive the shell briefly.
function consoleClients(pid: number): Promise<number[]> {
  validateTarget(pid);
  return new Promise((resolve, reject) => {
    const helper = fork(createRequire(import.meta.url).resolve('node-pty/lib/conpty_console_list_agent.js'),
      [String(pid)], { silent: true, timeout: 2500 });
    helper.once('error', reject);
    helper.once('close', () => reject(new Error('Console inspection failed')));
    helper.once('message', (message: { consoleProcessList?: number[] }) => {
      const clients = message?.consoleProcessList;
      if (!Array.isArray(clients) || !clients.includes(pid)) {
        reject(new Error('Console owner could not be confirmed'));
        return;
      }
      resolve(clients.filter(id => id !== helper.pid && id !== pid));
    });
  });
}

async function posixClients(pid: number): Promise<number[]> {
  validateTarget(pid);
  const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 2500 });
  const children = new Map<number, number[]>();
  for (const line of stdout.trim().split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!child || !parent) continue;
    const siblings = children.get(parent);
    if (siblings) siblings.push(child);
    else children.set(parent, [child]);
  }
  const clients = new Set(children.get(pid));
  for (const parent of clients) for (const child of children.get(parent) ?? []) clients.add(child);
  return [...clients];
}

export function isProcessAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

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
    return { clients: consoleClients, kill: async (pid) => { validateTarget(pid); await execFileAsync('taskkill.exe', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, timeout: 5000 }); } };
  }
  return {
    clients: posixClients,
    kill: async (pid) => {
      validateTarget(pid);
      try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { return; } }
      await new Promise((resolve) => setTimeout(resolve, 250));
      try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* exited */ } }
    },
  };
}
