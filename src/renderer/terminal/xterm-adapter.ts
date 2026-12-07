import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { isUsableTerminalViewport } from '@shared/terminal/viewport-size';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import type { ThemeId } from '@shared/types';
import { ownBrowserTerminalInput } from './xterm-protocol-input';
import { applyXtermSnapshotState, type XtermSnapshotState } from '@shared/terminal/xterm-snapshot-state';
import {
  getXtermTheme,
  isLightTheme,
  LIGHT_THEME_MIN_CONTRAST,
} from '@renderer/theme/xterm-themes';

// Keep the old frame painted while a full-state snapshot replaces both buffers.
// This resets every mode SerializeAddon can restore without using RIS/DECSTR,
// because either reset would also turn synchronized output off mid-transaction.
const SYNCHRONIZED_REPLAY_BEGIN = [
  '\x18',
  '\x1b[?2026h',
  '\x1b[?1049l',
  '\x1b[?1l',
  '\x1b[?66l',
  '\x1b[?2004l',
  '\x1b[4l',
  '\x1b[?6l',
  '\x1b[?45l',
  '\x1b[?1004l',
  '\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l',
  '\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1016l',
  '\x1b[?7h\x1b[?25h',
  '\x1b[r\x1b[0m\x1b(B',
  // ED 2 preserves history when scrollOnEraseInDisplay is enabled and can
  // leave colored blank rows behind. Home + ED 0 erases the whole viewport
  // unconditionally; ED 3 then discards history before the snapshot replaces it.
  '\x1b[H\x1b[J\x1b[3J',
].join('');

const SYNCHRONIZED_REPLAY_END = '\x1b[?2026l';

export interface BrowserXtermOptions {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  themeId: ThemeId | undefined;
  renderer: 'auto' | 'webgl' | 'dom';
  windowsBuild: number | null;
  openLink(event: MouseEvent, uri: string): void;
}

export class BrowserXtermAdapter {
  readonly terminal: Terminal;
  readonly fit = new FitAddon();
  readonly search = new SearchAddon();
  private webgl: WebglAddon | null = null;
  private readonly releaseInputOwnership: () => void;
  private themeId: ThemeId | undefined;

  constructor(private readonly options: BrowserXtermOptions) {
    this.themeId = options.themeId;
    this.terminal = new Terminal({
      scrollback: 5000,
      scrollOnEraseInDisplay: true,
      fontFamily: options.fontFamily,
      fontSize: options.fontSize,
      lineHeight: options.lineHeight,
      theme: getXtermTheme(options.themeId),
      minimumContrastRatio: isLightTheme(options.themeId) ? LIGHT_THEME_MIN_CONTRAST : 1,
      scrollbar: { width: 10 },
      linkHandler: { activate: options.openLink },
      allowProposedApi: true,
      ...(options.windowsBuild
        ? { windowsPty: { backend: 'conpty' as const, buildNumber: options.windowsBuild } }
        : {}),
    });
    this.releaseInputOwnership = ownBrowserTerminalInput(this.terminal);
    this.terminal.loadAddon(this.fit);
    this.terminal.loadAddon(new WebLinksAddon(options.openLink));
    this.terminal.loadAddon(this.search);
  }

  open(host: HTMLElement): void {
    this.terminal.open(host);
    if (this.options.renderer === 'dom') return;
    try {
      this.webgl = new WebglAddon();
      this.webgl.onContextLoss(() => {
        try {
          this.webgl?.dispose();
        } catch {
          // DOM fallback remains usable.
        }
        this.webgl = null;
      });
      this.terminal.loadAddon(this.webgl);
    } catch {
      this.webgl = null;
    }
  }

  fitToViewport(): boolean {
    const size = this.fit.proposeDimensions();
    if (!size || !isUsableTerminalViewport(size.cols, size.rows)) return false;
    this.terminal.resize(size.cols, size.rows);
    return true;
  }

  updateAppearance(options: {
    themeId: ThemeId;
    fontFamily: string;
    fontSize: number;
    lineHeight: number;
  }): void {
    if (this.themeId !== options.themeId) {
      this.terminal.options.theme = getXtermTheme(options.themeId);
      this.themeId = options.themeId;
    }
    this.terminal.options.minimumContrastRatio = isLightTheme(options.themeId)
      ? LIGHT_THEME_MIN_CONTRAST
      : 1;
    this.terminal.options.fontFamily = options.fontFamily;
    this.terminal.options.fontSize = options.fontSize;
    this.terminal.options.lineHeight = options.lineHeight;
  }

  beginSynchronizedReplay(): void {
    this.terminal.write(SYNCHRONIZED_REPLAY_BEGIN);
  }

  restoreState(state: XtermSnapshotState): void {
    // Focus/keyboard activity initializes the browser cursor independently of
    // the headless mirror. Replaying its snapshot must not hide that cursor.
    applyXtermSnapshotState(this.terminal, state, { preserveInitializedCursor: true });
  }

  /** xterm sends legacy mouse reports through onBinary, not onData. */
  onInput(listener: (data: string, encoding: 'utf8' | 'binary') => void): { dispose(): void } {
    const text = this.terminal.onData((data) => listener(data, 'utf8'));
    const binary = this.terminal.onBinary((data) => listener(data, 'binary'));
    return {
      dispose: () => {
        text.dispose();
        binary.dispose();
      },
    };
  }

  endSynchronizedReplay(callback?: () => void): void {
    this.terminal.write(SYNCHRONIZED_REPLAY_END, callback);
  }

  dispose(): void {
    try {
      this.webgl?.dispose();
    } catch {
      // Continue terminal disposal.
    }
    this.webgl = null;
    this.releaseInputOwnership();
    this.terminal.dispose();
  }
}

export type BrowserTerminal = Terminal;
