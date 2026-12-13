import { describe, expect, it } from 'vitest';
import { visibleText } from './visible-text';

describe('visibleText', () => {
  it('keeps ordinary text, line breaks and tabs', () => {
    expect(visibleText('npm run dev\n\t--host 中文 🚀')).toBe('npm run dev\n\t--host 中文 🚀');
  });

  it('shows control characters instead of letting them act', () => {
    expect(visibleText('a\x1b[2Kb\rc\x00\x7f')).toBe('a␛[2Kb␍c␀␡');
  });

  it('shows direction overrides and invisible characters', () => {
    expect(visibleText('rm‮ txt.exe​﻿')).toBe('rm⟨U+202E⟩ txt.exe⟨U+200B⟩⟨U+FEFF⟩');
    expect(visibleText('a b\u0085c')).toBe('a⟨U+2028⟩b⟨U+0085⟩c');
  });
});
