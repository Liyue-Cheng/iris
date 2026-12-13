/**
 * Make characters that can hide or reorder text visible before a person
 * approves it. Line breaks and tabs keep their layout; every other control
 * character and every invisible or direction-changing format character is
 * replaced by a printable stand-in.
 */
const FORMAT = /[­؜᠎​-‏‪-‮⁠-⁩﻿￹-￻]/;

export function visibleText(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\n' || char === '\t') out += char;
    else if (char === '\r') out += '␍';
    else if (code < 0x20) out += String.fromCodePoint(0x2400 + code);
    else if (code === 0x7f) out += '␡';
    else if ((code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029 || FORMAT.test(char)) {
      out += `⟨U+${code.toString(16).toUpperCase().padStart(4, '0')}⟩`;
    } else out += char;
  }
  return out;
}
