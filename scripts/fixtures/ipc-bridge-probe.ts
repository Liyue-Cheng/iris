import { app, BrowserWindow, ipcMain } from 'electron';
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError, type IpcRequest } from '../../src/shared/app-error';
import { CHANNELS } from '../../src/shared/protocol';
import { serializeIpcError } from '../../src/main/ipc-error';

const directory = __dirname;
mkdirSync(join(directory, 'profile'), { recursive: true });
app.setPath('userData', join(directory, 'profile'));
app.disableHardwareAcceleration();
const results: unknown[] = [];
let finished = false;
const deadline = setTimeout(() => finish(1, 'diagnostic timed out'), 25_000);
function finish(code: number, error?: string): void {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  const result = { electron: process.versions.electron, results, ...(error ? { error } : {}) };
  writeFileSync(join(directory, 'result.json'), JSON.stringify(result, null, 2));
  console.log(error ? JSON.stringify(result, null, 2) :
    `PASS: ${results.length} IPC bridge checks (Electron ${process.versions.electron})`);
  app.exit(code);
}
process.on('uncaughtException', error => finish(1, error.stack));
process.on('unhandledRejection', error => finish(1, String(error)));

async function run(): Promise<void> {
  await app.whenReady();
  ipcMain.handle('bridge:echo', (_event, request: IpcRequest<unknown>) => ({ ok: true, value: request }));
  ipcMain.handle('bridge:undefined', () => ({ ok: true, value: undefined }));
  ipcMain.handle('bridge:invalid', () => ({ unexpected: true }));
  ipcMain.handle('bridge:event', (event, request: IpcRequest<unknown>) => {
    event.sender.send('bridge:notification', request.payload);
    return { ok: true, value: undefined };
  });
  ipcMain.handle('bridge:failure', (_event, request: IpcRequest<unknown>) => ({
    ok: false, error: serializeIpcError('doc:save', new AppError('document', 'WriteConflict', 'Document changed', {
      retryable: true, details: { path: 'issue.md' },
    }), request.meta, 'document-incident'),
  }));
  let configured: { code: string; scope: unknown; session: unknown };
  ipcMain.handle('bridge:configure', (_event, request: IpcRequest<typeof configured>) => {
    configured = request.payload;
    return { ok: true, value: undefined };
  });
  ipcMain.handle(CHANNELS.SESSION_LIST, () => ({
    ok: true, value: { scope: configured.scope, sessions: [configured.session], revision: 0 },
  }));
  for (const channel of [CHANNELS.SESSION_INPUT, CHANNELS.SESSION_RESIZE]) {
    ipcMain.handle(channel, (_event, request: IpcRequest<unknown>) => ({
      ok: false,
      error: serializeIpcError(channel, new AppError('session', configured.code, 'Terminal request rejected', {
        details: { sessionId: 'terminal', reason: configured.code }, retryable: false,
      }), request.meta, 'bridge-incident'),
    }));
  }
  const fixture = join(directory, 'fixture.html');
  writeFileSync(fixture, '<!doctype html><title>IPC bridge fixture</title><script src="renderer.js"></script>');
  const win = new BrowserWindow({ show: false, webPreferences: {
    preload: join(directory, 'preload.mjs'), sandbox: false, contextIsolation: true,
  } });
  await win.loadFile(fixture);
  const api = await win.webContents.executeJavaScript('window.probeApi()');
  results.push({ api });
  assert.deepEqual(api.echo.payload, { nested: [false, null, '中文'] });
  assert.equal(api.echo.meta.correlationId, 'echo-correlation');
  assert.equal(typeof api.echo.meta.requestId, 'string');
  assert.equal(api.undefinedResult, true);
  assert.equal(api.invalidEnvelope, '[preload] Invalid IPC result envelope for bridge:invalid');
  assert.deepEqual(api.events, [{ delivered: true }]);
  assert.equal(api.error.isError, true);
  assert.equal(api.error.code, 'WriteConflict');
  assert.equal(api.error.message, 'Document changed');
  assert.equal(api.error.retryable, true);
  assert.equal(api.error.correlationId, 'error-correlation');
  assert.equal(api.error.incidentId, 'document-incident');
  assert.deepEqual(api.error.details, { path: 'issue.md' });
  assert.equal(api.filePath, '');
  assert.ok(api.windowsBuild === null || typeof api.windowsBuild === 'number');
  for (const channel of [CHANNELS.SESSION_INPUT, CHANNELS.SESSION_RESIZE]) {
    for (const code of ['SessionExited', 'SessionNotFound', 'WindowClosing', 'SessionInputRejected', 'SessionResizeRejected']) {
      const result = await win.webContents.executeJavaScript(`window.probeTerminalIo(${JSON.stringify(code)}, ${JSON.stringify(channel)})`);
      results.push({ channel, code, ...result });
      assert.equal(result.error.code, code, 'structured error code survives the isolated preload');
      assert.equal(result.error.isError, true, 'renderer receives a native Error');
      assert.equal(result.error.incidentId, 'bridge-incident');
      assert.equal(typeof result.error.requestId, 'string');
      assert.deepEqual(result.error.details, { sessionId: 'terminal', reason: code });
      assert.equal(result.error.domain, 'session');
      assert.equal(result.sessionStillPresent, true, 'destruction is still pending');
      const failed = code === 'SessionInputRejected' || code === 'SessionResizeRejected';
      assert.equal(result.disconnected, failed);
      assert.equal(result.transientDisconnect, failed, 'expected lifecycle rejection never flashes a banner');
      assert.equal(result.notifications.length, failed ? 1 : 0);
    }
  }
  win.destroy();
  finish(0);
}
void run().catch(error => finish(1, error.stack));
