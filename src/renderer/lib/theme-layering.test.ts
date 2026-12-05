/**
 * Layered-style colour floors for every theme (issue 2026-11-26-优化颜色).
 *
 * Parses global.css, resolves each theme's custom properties (var() and
 * `color-mix(in srgb, …)` over hex colours) the way the browser would on the
 * theme root, and checks the base sheet against the raised pane and against
 * what sits on the sheet (.iris-on-shell: hover, selection, text).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEME_BASE_COLORS } from '@shared/theme-colors';
import type { ThemeId } from '@shared/types';

const css = readFileSync(resolve(__dirname, '../styles/global.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

type Rgba = [number, number, number, number];

/** Declarations from every top-level rule whose selector list targets the
 *  theme root (`[data-theme]` or `[data-theme='id']`), in source order. */
function themeDeclarations(theme: ThemeId): Map<string, string> {
  const decls = new Map<string, string>();
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of css.matchAll(rule)) {
    const selectors = (m[1] ?? '').split(',').map((s) => s.trim());
    const hit = selectors.some(
      (s) => s === '[data-theme]' || s === `[data-theme='${theme}']`,
    );
    if (!hit) continue;
    for (const d of (m[2] ?? '').split(';')) {
      const i = d.indexOf(':');
      if (i < 0) continue;
      const name = d.slice(0, i).trim();
      if (name.startsWith('--')) decls.set(name, d.slice(i + 1).trim());
    }
  }
  return decls;
}

/** Declarations of the .iris-on-shell scope. */
function onShellDeclarations(): Map<string, string> {
  const m = /\.iris-on-shell\s*\{([^{}]*)\}/.exec(css);
  const decls = new Map<string, string>();
  for (const d of (m?.[1] ?? '').split(';')) {
    const i = d.indexOf(':');
    if (i >= 0) decls.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
  }
  return decls;
}

function hex(value: string): Rgba {
  const h = value.slice(1);
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)).concat(1) as Rgba;
}

/** Split on top-level commas / whitespace-separated percentage. */
function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === sep && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function makeResolver(decls: Map<string, string>) {
  const resolveColor = (expr: string, seen: string[] = []): Rgba => {
    const e = expr.trim();
    if (e.startsWith('#')) return hex(e);
    if (e === 'transparent') return [0, 0, 0, 0];
    if (e === 'black') return [0, 0, 0, 1];
    if (e === 'white') return [255, 255, 255, 1];
    const v = /^var\((--[\w-]+)\)$/.exec(e);
    if (v?.[1]) {
      const name = v[1];
      if (seen.includes(name)) throw new Error(`cycle: ${[...seen, name].join(' → ')}`);
      const val = decls.get(name);
      if (val === undefined) throw new Error(`undefined ${name}`);
      return resolveColor(val, [...seen, name]);
    }
    const mix = /^color-mix\(in srgb,([\s\S]*)\)$/.exec(e);
    if (mix?.[1]) {
      const parts = splitTop(mix[1], ',').map((p) => {
        const pm = /^(.*?)\s+(\d+(?:\.\d+)?)%$/.exec(p);
        return pm?.[1] ? { c: pm[1], p: Number(pm[2]) / 100 } : { c: p, p: undefined };
      });
      const [a, b] = parts;
      if (!a || !b || parts.length !== 2) throw new Error(`bad color-mix: ${e}`);
      const pa = a.p ?? (b.p !== undefined ? 1 - b.p : 0.5);
      const pb = b.p ?? 1 - pa;
      const ca = resolveColor(a.c, seen);
      const cb = resolveColor(b.c, seen);
      // Premultiplied-alpha interpolation, as CSS color-mix specifies.
      const alpha = ca[3] * pa + cb[3] * pb;
      const ch = (i: 0 | 1 | 2) =>
        alpha === 0 ? 0 : (ca[i] * ca[3] * pa + cb[i] * cb[3] * pb) / alpha;
      return [ch(0), ch(1), ch(2), alpha];
    }
    throw new Error(`unsupported colour expression: ${e}`);
  };
  return resolveColor;
}

function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3];
  const ch = (i: 0 | 1 | 2) => top[i] * a + under[i] * (1 - a);
  return [ch(0), ch(1), ch(2), 1];
}

function luminance([r, g, b]: Rgba): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const x = Math.max(luminance(a), luminance(b));
  const y = Math.min(luminance(a), luminance(b));
  return (x + 0.05) / (y + 0.05);
}

const THEMES = Object.keys(THEME_BASE_COLORS) as ThemeId[];
const onShell = onShellDeclarations();

describe('layered-style theme colours', () => {
  it('Iris text, actions and syntax colours remain readable on porcelain', () => {
    const color = makeResolver(themeDeclarations('iris'));
    const background = color('var(--background)');
    for (const token of ['--foreground', '--muted-foreground', '--rp-iris', '--rp-rose', '--rp-gold', '--rp-pine', '--rp-foam']) {
      expect(contrast(color(`var(${token})`), background), token).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(color('var(--primary)'), color('var(--primary-foreground)'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color('var(--destructive)'), color('var(--destructive-foreground)'))).toBeGreaterThanOrEqual(4.5);
  });

  it('.iris-on-shell re-scopes hover, selection and inset surfaces', () => {
    expect(onShell.get('--muted')).toBe('var(--shell-hover)');
    expect(onShell.get('--accent')).toBe('var(--shell-active)');
    expect(onShell.get('--card')).toBe('var(--raised)');
  });

  it.each(THEMES)('%s: base sheet, raised pane and on-sheet states', (theme) => {
    const decls = themeDeclarations(theme);
    expect(decls.get('--shell'), 'every theme declares its own --shell').toMatch(/^#/);
    const color = makeResolver(decls);
    const shell = color('var(--shell)');
    const raised = color('var(--raised)');
    expect(shell[3]).toBe(1);

    // The raised pane keeps the theme background, i.e. xterm's background.
    const bg = color('var(--background)');
    expect(bg.slice(0, 3).map(Math.round)).toEqual(
      hex(THEME_BASE_COLORS[theme].background).slice(0, 3),
    );

    // Iris intentionally shares one white surface across the existing layout.
    if (theme === 'iris') expect(raised).toEqual(shell);
    else expect(contrast(raised, shell), 'raised / shell').toBeGreaterThanOrEqual(1.04);
    expect(contrast(over(color('var(--shell-hover)'), shell), shell), 'hover / shell')
      .toBeGreaterThanOrEqual(1.08);
    expect(contrast(over(color('var(--shell-active)'), shell), shell), 'selected / shell')
      .toBeGreaterThanOrEqual(1.25);
    expect(contrast(over(color('var(--foreground)'), shell), shell), 'text / shell')
      .toBeGreaterThanOrEqual(4.5);
    expect(contrast(over(color('var(--muted-foreground)'), shell), shell), 'muted text / shell')
      .toBeGreaterThanOrEqual(3);
  });
});
