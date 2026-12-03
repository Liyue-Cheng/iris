/**
 * Tailwind config. Color tokens map to CSS variables defined per-theme in
 * src/renderer/styles/global.css ([data-theme='...'] blocks). Values are raw
 * hex vars (not the shadcn hsl(var(--x)) convention) so Marina's Rose Pine
 * palette can be carried over verbatim.
 */
const path = require('path');

/** A theme token that still honours Tailwind's opacity modifier
 *  (`bg-card/30`, `after:bg-border/40`). A bare token('x') string gives
 *  Tailwind no channels to splice alpha into, so every `/NN` utility was
 *  silently dropped; color-mix keeps the raw-hex tokens and adds alpha.
 *  Without a modifier Tailwind substitutes 1 → plain 100% mix. */
const token = (name) =>
  `color-mix(in srgb, var(--${name}) calc(<alpha-value> * 100%), transparent)`;

/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: [
    'selector',
    '[data-theme="rose-pine"], [data-theme="rose-pine-moon"], [data-theme="saas-dark"], [data-theme="business"], [data-theme="ubuntu"], [data-theme="windows-terminal"], [data-theme="one-dark-pro"], [data-theme="dracula"], [data-theme="tokyo-night"], [data-theme="catppuccin-mocha"]',
  ],
  content: [path.join(__dirname, 'src/renderer/**/*.{ts,tsx,html}')],
  theme: {
    extend: {
      colors: {
        background: token('background'),
        foreground: token('foreground'),
        // Base sheet under the title bar / tree / document column.
        shell: token('shell'),
        card: {
          DEFAULT: token('card'),
          foreground: token('card-foreground'),
        },
        popover: {
          DEFAULT: token('popover'),
          foreground: token('popover-foreground'),
        },
        primary: {
          DEFAULT: token('primary'),
          foreground: token('primary-foreground'),
        },
        secondary: {
          DEFAULT: token('secondary'),
          foreground: token('secondary-foreground'),
        },
        muted: {
          DEFAULT: token('muted'),
          foreground: token('muted-foreground'),
        },
        accent: {
          DEFAULT: token('accent'),
          foreground: token('accent-foreground'),
        },
        destructive: {
          DEFAULT: token('destructive'),
          foreground: token('destructive-foreground'),
        },
        border: token('border'),
        // Second (and only second) border tier — list rows / indent guides.
        subtle: token('border-subtle'),
        input: token('input'),
        ring: token('ring'),
        // Status / accent palette (Rosé Pine names, aliased per theme) —
        // `bg-rp-gold/20` etc. so tinted chips honour the opacity modifier.
        rp: {
          love: token('rp-love'),
          gold: token('rp-gold'),
          rose: token('rp-rose'),
          pine: token('rp-pine'),
          foam: token('rp-foam'),
          iris: token('rp-iris'),
        },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      fontFamily: {
        // Resolves to the user's override, else the theme font (global.css).
        sans: ['var(--ui-font-family, var(--theme-font-ui))'],
        mono: ['Cascadia Mono', 'JetBrains Mono', 'Consolas', 'LXGW WenKai Mono', 'monospace'],
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
};
