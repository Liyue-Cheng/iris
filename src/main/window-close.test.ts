import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { wireWindowClose } from './window-close';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const events = new EventEmitter();
  let destroyed = false;
  const window = {
    on: events.on.bind(events),
    isDestroyed: () => destroyed,
    close: vi.fn(() => {
      let prevented = false;
      events.emit('close', { preventDefault: () => { prevented = true; } });
      if (!prevented) destroyed = true;
    }),
  };
  const options = {
    window,
    approved: vi.fn(() => false), blocked: vi.fn(() => false),
    flush: vi.fn(async () => true), valid: vi.fn(() => true),
    confirm: vi.fn(() => true), shutdown: vi.fn(async () => {}),
    resume: vi.fn(), pendingChanged: vi.fn(), failed: vi.fn(),
  };
  wireWindowClose(options);
  return { ...options, destroy: () => { destroyed = true; } };
}

describe('window close isolation', () => {
  it('releases the local close lock before a synchronous last-window quit', async () => {
    const a = fixture();
    let closing = false;
    let lockAtFinalClose: boolean | undefined;
    a.pendingChanged.mockImplementation((pending) => { closing = pending; });
    const close = a.window.close.getMockImplementation()!;
    a.window.close.mockImplementation(() => {
      close();
      if (a.window.isDestroyed()) lockAtFinalClose = closing;
    });

    a.window.close();
    await vi.waitFor(() => expect(a.window.isDestroyed()).toBe(true));
    expect(lockAtFinalClose).toBe(false);
  });

  it('waits for save and cleanup, coalesces repeat clicks, and leaves the other window alive', async () => {
    const a = fixture(); const b = fixture();
    const saved = deferred<boolean>(); const cleaned = deferred<void>();
    a.flush.mockReturnValue(saved.promise); a.shutdown.mockReturnValue(cleaned.promise);
    a.window.close(); a.window.close();
    expect(a.flush).toHaveBeenCalledOnce();
    expect(a.shutdown).not.toHaveBeenCalled();
    saved.resolve(true);
    await vi.waitFor(() => expect(a.shutdown).toHaveBeenCalledOnce());
    a.window.close();
    expect(a.window.isDestroyed()).toBe(false);
    expect(b.flush).not.toHaveBeenCalled(); expect(b.shutdown).not.toHaveBeenCalled();
    cleaned.resolve();
    await vi.waitFor(() => expect(a.window.isDestroyed()).toBe(true));
    expect(b.window.isDestroyed()).toBe(false);
    expect(a.resume).not.toHaveBeenCalled();
  });

  it.each(['save', 'cancel', 'navigation', 'global-quit'])(
    'preserves sessions on %s and allows a fresh retry', async (reason) => {
      const a = fixture();
      if (reason === 'save') a.flush.mockResolvedValueOnce(false);
      if (reason === 'cancel') a.confirm.mockReturnValueOnce(false);
      if (reason === 'navigation') a.valid.mockReturnValueOnce(false);
      if (reason === 'global-quit') a.blocked.mockReturnValueOnce(false).mockReturnValueOnce(true);
      a.window.close();
      await vi.waitFor(() => expect(a.resume).toHaveBeenCalledOnce());
      expect(a.shutdown).not.toHaveBeenCalled(); expect(a.window.isDestroyed()).toBe(false);
      a.window.close();
      await vi.waitFor(() => expect(a.window.isDestroyed()).toBe(true));
      expect(a.flush).toHaveBeenCalledTimes(2); expect(a.shutdown).toHaveBeenCalledOnce();
    },
  );

  it.each(['flush', 'confirm', 'shutdown'] as const)('contains an exception from %s to its window', async (step) => {
    const a = fixture(); const b = fixture();
    a[step].mockImplementationOnce(() => { throw new Error('backend failed'); });
    a.window.close();
    await vi.waitFor(() => expect(a.failed).toHaveBeenCalledOnce());
    expect(a.resume).toHaveBeenCalledOnce(); expect(a.window.isDestroyed()).toBe(false);
    expect(b.shutdown).not.toHaveBeenCalled(); expect(b.window.isDestroyed()).toBe(false);
  });

  it('does not act on a window destroyed while saving', async () => {
    const a = fixture(); const saved = deferred<boolean>();
    a.flush.mockReturnValue(saved.promise);
    a.window.close(); a.destroy(); saved.resolve(true);
    await vi.waitFor(() => expect(a.pendingChanged).toHaveBeenLastCalledWith(false));
    expect(a.confirm).not.toHaveBeenCalled(); expect(a.shutdown).not.toHaveBeenCalled();
    expect(a.resume).not.toHaveBeenCalled(); expect(a.failed).not.toHaveBeenCalled();
  });

  it('keeps concurrent close decisions independent', async () => {
    const a = fixture(); const b = fixture(); const c = fixture();
    a.flush.mockResolvedValue(false);
    a.window.close(); b.window.close();
    await vi.waitFor(() => expect(b.window.isDestroyed()).toBe(true));
    expect(a.window.isDestroyed()).toBe(false); expect(c.window.isDestroyed()).toBe(false);
    expect(a.shutdown).not.toHaveBeenCalled(); expect(c.flush).not.toHaveBeenCalled();
  });

  it('does not start a local transaction during a global quit, and accepts an approved quit', () => {
    const a = fixture();
    a.blocked.mockReturnValue(true); a.window.close();
    expect(a.window.isDestroyed()).toBe(false); expect(a.flush).not.toHaveBeenCalled();
    a.approved.mockReturnValue(true); a.window.close();
    expect(a.window.isDestroyed()).toBe(true); expect(a.flush).not.toHaveBeenCalled();
  });
});
