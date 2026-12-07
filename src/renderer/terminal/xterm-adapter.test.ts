// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { BrowserXtermAdapter } from './xterm-adapter';
import { TerminalMirror } from '../../main/terminal/terminal-mirror';

// These tests exercise input, not canvas rendering. xterm probes canvas at import.
vi.hoisted(() => { HTMLCanvasElement.prototype.getContext = () => null; });

describe('BrowserXtermAdapter input', () => {
  it('preserves the browser buffer through unusable fits and resizes once layout settles', () => {
    const adapter = new BrowserXtermAdapter({
      fontFamily: 'monospace', fontSize: 13, lineHeight: 1.2,
      themeId: undefined, renderer: 'dom', windowsBuild: null, openLink() {},
    });
    const resize = vi.spyOn(adapter.terminal, 'resize');
    const measure = vi.spyOn(adapter.fit, 'proposeDimensions');
    try {
      measure.mockReturnValueOnce(undefined).mockReturnValueOnce({ cols: 2, rows: 52 })
        .mockReturnValueOnce({ cols: 56, rows: 2 }).mockReturnValueOnce({ cols: 57, rows: 52 });
      expect(adapter.fitToViewport()).toBe(false);
      expect(adapter.fitToViewport()).toBe(false);
      expect(adapter.fitToViewport()).toBe(false);
      expect(resize).not.toHaveBeenCalled();
      expect(adapter.fitToViewport()).toBe(true);
      expect(resize).toHaveBeenCalledExactlyOnceWith(57, 52);
    } finally { adapter.dispose(); }
  });

  it('retains a browser-initialized cursor on replay while respecting program cursor hiding', async () => {
    const adapter = new BrowserXtermAdapter({
      fontFamily: 'monospace', fontSize: 13, lineHeight: 1.2,
      themeId: undefined, renderer: 'dom', windowsBuild: null, openLink: () => undefined,
    });
    const mirror = new TerminalMirror(adapter.terminal.cols, adapter.terminal.rows, 100);
    const core = (adapter.terminal as unknown as {
      _core: { coreService: { isCursorInitialized: boolean; isCursorHidden: boolean } };
    })._core;
    try {
      // Browser focus does this without emitting any PTY data. The native
      // Electron compatibility fixture exercises the real focus event too.
      core.coreService.isCursorInitialized = true;
      mirror.write('prompt');
      const snapshot = await mirror.snapshot(100, 1000);
      expect(snapshot.continuationState.isCursorInitialized).toBe(false);
      adapter.restoreState(snapshot.continuationState);
      expect(core.coreService.isCursorInitialized).toBe(true);
      expect(core.coreService.isCursorHidden).toBe(false);
      mirror.write('\x1b[?25l');
      const hidden = await mirror.snapshot(100, 1000);
      adapter.restoreState(hidden.continuationState);
      expect(core.coreService.isCursorHidden).toBe(true);
      expect(core.coreService.isCursorInitialized).toBe(true);
    } finally { mirror.dispose(); adapter.dispose(); }
  });

  it('suppresses parser replies while forwarding actual text, SGR mouse and focus input', async () => {
    const adapter = new BrowserXtermAdapter({
      fontFamily: 'monospace', fontSize: 13, lineHeight: 1.2,
      themeId: undefined, renderer: 'dom', windowsBuild: null, openLink: () => undefined,
    });
    const listener = vi.fn();
    const subscription = adapter.onInput(listener);
    const core = (adapter.terminal as unknown as {
      _core: { coreService: { triggerDataEvent(data: string, user?: boolean): void } };
    })._core;
    try {
      await new Promise<void>((resolve) => adapter.terminal.write('hello\x1b[6n\x1b[c\x1b[>c\x1b[?1006$p\x1bP$qm\x1b\\', resolve));
      expect(listener).not.toHaveBeenCalled();
      adapter.terminal.input('中文\r');
      core.coreService.triggerDataEvent('\x1b[<0;10;5M', true);
      core.coreService.triggerDataEvent('\x1b[I');
      core.coreService.triggerDataEvent('\x1b[O');
      expect(listener.mock.calls).toEqual([
        ['中文\r', 'utf8'], ['\x1b[<0;10;5M', 'utf8'], ['\x1b[I', 'utf8'], ['\x1b[O', 'utf8'],
      ]);
    } finally { subscription.dispose(); adapter.dispose(); }
  });

  it('forwards text and legacy mouse bytes separately and disposes both listeners', () => {
    const adapter = new BrowserXtermAdapter({
      fontFamily: 'monospace', fontSize: 13, lineHeight: 1.2,
      themeId: undefined, renderer: 'dom', windowsBuild: null, openLink: () => undefined,
    });
    const listener = vi.fn();
    const subscription = adapter.onInput(listener);
    // Exercise xterm's actual input emitters, including bytes that are not UTF-8.
    const core = (adapter.terminal as unknown as {
      _core: { coreService: { triggerBinaryEvent(data: string): void } };
    })._core;
    const mouse = '\x1b[M \xc8\xff';
    try {
      adapter.terminal.input('中文\r');
      core.coreService.triggerBinaryEvent(mouse);
      expect(listener.mock.calls).toEqual([['中文\r', 'utf8'], [mouse, 'binary']]);
      subscription.dispose();
      adapter.terminal.input('ignored');
      core.coreService.triggerBinaryEvent(mouse);
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      subscription.dispose();
      adapter.dispose();
    }
  });
});
