// Launch the actual packaged executable and inspect its renderer over CDP.
// No launcher, patched app entry, or development Electron is used.
import { buildOutput } from './build-output.mjs';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, appendFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, relative, isAbsolute, basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const expectedVersion = process.argv[3] ?? version;
const base = buildOutput(process.cwd(), version);
const executable = process.argv[2] ? resolve(process.argv[2]) : process.platform === 'win32'
  ? join(base, 'win-unpacked', 'Iris.exe')
  : join(base, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Iris.app/Contents/MacOS/Iris');
// Use the native implementation: realpathSync's JS implementation can retain
// Windows 8.3 aliases, unlike the async realpath used by the application.
const profile = realpathSync.native(process.argv[4] ? resolve(process.argv[4]) : mkdtempSync(join(tmpdir(), 'iris-packaged-smoke-')));
const profileRelative = relative(realpathSync.native(tmpdir()), profile);
if (isAbsolute(profileRelative) || profileRelative.startsWith('..') || !basename(profile).startsWith('iris-packaged-smoke-')) {
  throw new Error('Smoke profile must be a dedicated iris-packaged-smoke-* temporary directory');
}
const diagnostics = resolve('.cache/packaged-smoke');
mkdirSync(diagnostics, { recursive: true });
const log = join(diagnostics, 'launch.log');
writeFileSync(log, `executable=${executable}\nprofile=${profile}\n`);
const env = { ...process.env, HOME: profile, USERPROFILE: profile,
  APPDATA: join(profile, 'roaming'), LOCALAPPDATA: join(profile, 'local'),
  XDG_CONFIG_HOME: join(profile, 'config'), XDG_CACHE_HOME: join(profile, 'cache') };
for (const path of [env.APPDATA, env.LOCALAPPDATA, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME]) mkdirSync(path, { recursive: true });
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'IRIS_DEVTOOLS', 'PORTABLE_EXECUTABLE_DIR']) delete env[key];
const child = spawn(executable, ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
  `--user-data-dir=${join(profile, 'chromium')}`, '--disable-gpu'], {
  env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '', exited = false, launchError;
child.once('error', error => { launchError = error; });
const closed = new Promise(resolveExit => child.once('close', code => { exited = true; resolveExit(code); }));
for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {
  output += bytes.toString(); appendFileSync(log, bytes);
});
let socket;
let sequence = 0;
const pending = new Map();
const failures = [];
function command(method, params = {}) {
  return new Promise((resolveResult, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 5000);
    pending.set(id, message => { clearTimeout(timeout); message.error ? reject(new Error(JSON.stringify(message.error))) : resolveResult(message.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
try {
  const deadline = Date.now() + 45000;
  let page;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    if (exited) throw new Error('Packaged app exited before readiness');
    const endpoint = output.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1];
    if (endpoint) {
      const url = new URL(endpoint);
      const pages = await fetch(`http://${url.host}/json/list`, { signal: AbortSignal.timeout(3000) }).then(r => r.json());
      page = pages.find(p => p.type === 'page' && p.url.startsWith('file:'));
      if (page) break;
    }
    await delay(200);
  }
  if (!page) throw new Error('Packaged renderer did not appear');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolveOpen, reject) => {
    const timeout = setTimeout(() => reject(new Error('CDP connection timeout')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timeout); resolveOpen(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('CDP connection failed')); }, { once: true });
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
    if (message.method === 'Runtime.exceptionThrown' || message.method === 'Inspector.targetCrashed' ||
        (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error')) failures.push(message);
  });
  await command('Runtime.enable');
  let info;
  while (Date.now() < deadline) {
    const result = await command('Runtime.evaluate', { expression: `(async () => {
      if (!window.irisBridge || !document.getElementById('root')?.children.length) return null;
      return await window.irisBridge.invoke('app:info');
    })()`, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    if (result.result.value) { info = result.result.value; break; }
    await delay(200);
  }
  if (!info?.ok || info.value?.version !== expectedVersion || info.value?.arch !== process.arch) {
    throw new Error(`Packaged application metadata mismatch: ${JSON.stringify(info)}`);
  }
  const userData = relative(profile, realpathSync.native(info.value.userDataPath));
  if (isAbsolute(userData) || userData.startsWith('..')) throw new Error('App profile is not isolated');
  await delay(5000);
  if (exited || failures.length) throw new Error(`Packaged app failed: ${JSON.stringify(failures)}`);
  writeFileSync(join(diagnostics, 'result.json'), JSON.stringify({ executable, info, status: 'PASS' }, null, 2));
  console.log(`PASS: actual packaged application ${expectedVersion} (${process.arch}), preload IPC and renderer ready`);
} catch (error) {
  appendFileSync(log, `\n${error.stack}\n`);
  throw error;
} finally {
  socket?.close();
  if (!exited && child.pid) {
    if (process.platform === 'win32') {
      await new Promise(resolveKill => {
        const kill = spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { windowsHide: true, stdio: 'ignore' });
        kill.once('error', resolveKill); kill.once('close', resolveKill);
      });
    } else child.kill('SIGKILL');
    await Promise.race([closed, delay(5000)]);
  }
  // Keep the isolated profile for failed-run diagnosis; never remove user data.
}
