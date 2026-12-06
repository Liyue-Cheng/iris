import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./logger', () => ({ logger: { warn: vi.fn() } }));
import { sendToWindow } from './window-send';

function windowStub() {
  return { isDestroyed: vi.fn(() => false), webContents: {
    isDestroyed: vi.fn(() => false), send: vi.fn(),
  } };
}

describe('window event delivery during close', () => {
  it('does not access webContents after its window was destroyed', () => {
    const window = { isDestroyed: () => true,
      get webContents(): never { throw new Error('Object has been destroyed'); },
    } as unknown as BrowserWindow;
    expect(sendToWindow(window, 'settings:changed', {})).toBe(false);
  });

  it('does not send after webContents was destroyed while its window remains', () => {
    const window = windowStub();
    window.webContents.isDestroyed.mockReturnValue(true);
    expect(sendToWindow(window as unknown as BrowserWindow, 'settings:changed', {})).toBe(false);
    expect(window.webContents.send).not.toHaveBeenCalled();
  });

  it('a failing closing window cannot abort delivery to another window', () => {
    const settings = new EventEmitter();
    const closing = windowStub();
    const surviving = windowStub();
    closing.webContents.send.mockImplementation(() => { throw new Error('Render frame was disposed'); });
    for (const window of [closing, surviving]) {
      settings.on('changed', (payload) => sendToWindow(window as unknown as BrowserWindow, 'settings:changed', payload));
    }
    const payload = { theme: 'light' };
    expect(() => settings.emit('changed', payload)).not.toThrow();
    expect(surviving.webContents.send).toHaveBeenCalledWith('settings:changed', payload);
  });
});
