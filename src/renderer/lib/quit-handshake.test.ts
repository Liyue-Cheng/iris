// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CHANNELS, EVENTS } from '@shared/protocol';
import { wireQuitHandshake } from './quit-handshake';

const mocks = vi.hoisted(() => ({ flush: vi.fn(), get: vi.fn() }));
vi.mock('@renderer/stores/editor-store', () => ({ editorStore: { flushBeforeSwitch: mocks.flush, get: mocks.get } }));
let dispose: () => void;
const listeners = new Map<string, (payload?: unknown) => void>();
const invoke = vi.fn();
beforeEach(() => {
  vi.clearAllMocks(); listeners.clear();
  document.body.innerHTML = '<div id="root"></div>';
  mocks.flush.mockResolvedValue(true); mocks.get.mockReturnValue({ dirty: false, saving: false });
  invoke.mockResolvedValue(undefined);
  Object.defineProperty(window, 'api', { configurable: true, value: {
    invoke, on: (event: string, listener: (payload?: unknown) => void) => {
      listeners.set(event, listener); return () => listeners.delete(event);
    },
  } });
  dispose = wireQuitHandshake();
});
afterEach(() => { dispose(); document.body.innerHTML = ''; });
async function flush(freeze = true): Promise<void> {
  listeners.get(EVENTS.APP_FLUSH_BEFORE_QUIT)!({ requestId: 'one', freeze });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
}
it('freezes only after saving and resumes when another window cancels', async () => {
  await flush();
  expect(invoke).toHaveBeenCalledWith(CHANNELS.APP_FLUSH_DONE, { requestId: 'one', ok: true });
  expect(document.getElementById('root')!.hasAttribute('inert')).toBe(true);
  listeners.get(EVENTS.APP_RESUME_AFTER_QUIT)!();
  expect(document.getElementById('root')!.hasAttribute('inert')).toBe(false);
});
it.each(['dirty', 'saving', 'refusal', 'failure'])('refuses installation on %s', async (reason) => {
  mocks.get.mockReturnValue({ dirty: reason === 'dirty', saving: reason === 'saving' });
  if (reason === 'refusal') mocks.flush.mockResolvedValue(false);
  if (reason === 'failure') mocks.flush.mockRejectedValue(new Error('disk error'));
  await flush();
  expect(invoke).toHaveBeenCalledWith(CHANNELS.APP_FLUSH_DONE, { requestId: 'one', ok: false });
  expect(document.getElementById('root')!.hasAttribute('inert')).toBe(false);
});
it('does not freeze after the main process has timed out and resumed', async () => {
  let finish!: (ok: boolean) => void;
  mocks.flush.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
  listeners.get(EVENTS.APP_FLUSH_BEFORE_QUIT)!({ requestId: 'late', freeze: true });
  listeners.get(EVENTS.APP_RESUME_AFTER_QUIT)!();
  finish(true);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
  expect(document.getElementById('root')!.hasAttribute('inert')).toBe(false);
});
it('ordinary window closes use the same saving handshake without freezing', async () => {
  await flush(false);
  expect(invoke).toHaveBeenCalledWith(CHANNELS.APP_FLUSH_DONE, { requestId: 'one', ok: true });
  expect(document.getElementById('root')!.hasAttribute('inert')).toBe(false);
});
