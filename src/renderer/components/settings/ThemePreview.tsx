import { useId } from 'react';
import type { PaneStyle } from '@shared/types';
import { backdropClass, isColumnLayout } from '@renderer/lib/pane-layout';
import { cn } from '@renderer/lib/utils';

/** A paper-cut landscape tinted by the same CSS palette as the workspace.
 * Keep the sky and ridgelines scalable and the sun round at any width. */
export function ThemeLandscape({ dark }: { dark: boolean }): JSX.Element {
  const pine = useId();
  return (
    <div className="absolute inset-0 -z-10 bg-gradient-to-b from-primary/10 via-background to-rp-rose/25">
      <svg viewBox="0 0 110 92" className="absolute left-[31.5%] top-[13%] w-[17%]" fill="var(--rp-rose)">
        {dark ? (
          <>
            <path d="M66 18a24 24 0 1 0 27 30A21 21 0 0 1 66 18Z" />
            <path fill="var(--foreground)" d="m36 18 1 5 5 1-5 1-1 5-1-5-5-1 5-1zM88 7l1 3 3 1-3 1-1 3-1-3-3-1 3-1zM103 62l1 4 4 1-4 1-1 4-1-4-4-1 4-1Z" />
          </>
        ) : (
          <>
            <circle cx="68" cy="43" r="35" opacity=".08" />
            <circle cx="68" cy="43" r="23" />
          </>
        )}
      </svg>
      <svg className="absolute inset-0 size-full" viewBox="0 0 664 160" preserveAspectRatio="none">
        <defs>
          <path id={pine} d="M0 0 -3 10 -1 9 -5 17 -2 16 -7 25 -4 24 -9 34 H9 L4 24 7 25 2 16 5 17 1 9 3 10Z" />
        </defs>
        <g fill="var(--primary)">
          <path opacity=".14" d="M0 137 85 121 122 125 159 113 181 115 223 100 235 102 260 92 277 96 301 86 326 93 379 69 414 84 664 45V160H0Z" />
          <path opacity=".21" d="M0 129 44 118 70 119 95 113 113 114 147 108 188 120 235 116 263 108 286 113 328 94 348 97 407 75 664 58V160H0Z" />
          <path opacity=".34" d="M0 109Q62 125 111 127T202 138Q242 130 289 125T383 100L664 99V160H0Z" />
          <path opacity=".6" d="M0 127Q64 123 131 140T244 154Q286 142 302 139T365 115L664 128V160H0Z" />
        </g>
        <g fill="color-mix(in srgb,var(--primary) 70%,var(--foreground))">
          <path d="M0 137Q42 141 97 160H0ZM235 160Q292 155 335 138L380 130 664 140V160Z" />
          <use href={`#${pine}`} transform="translate(4 97) scale(1.25)" />
          <use href={`#${pine}`} transform="translate(20 110) scale(.95)" />
          <use href={`#${pine}`} transform="translate(35 126) scale(.6)" />
          <use href={`#${pine}`} transform="translate(295 137) scale(.47)" />
          <use href={`#${pine}`} transform="translate(307 121) scale(.8)" />
          <use href={`#${pine}`} transform="translate(321 100) scale(1.32)" />
          <use href={`#${pine}`} transform="translate(338 108)" />
        </g>
        {!dark && (
          <path d="M227 80q5 -1 8 3 2 -5 7 -6M242 68q4 0 6 3 1 -4 5 -5M249 84q3 -1 5 2 1 -3 4 -4"
            fill="none" stroke="var(--foreground)" strokeWidth="1.25" strokeLinecap="round" opacity=".6" />
        )}
      </svg>
    </div>
  );
}

/** Scaled-down window chrome, document outline and terminal. No project
 * content or application state is mounted inside the preview. */
export function WorkspacePreview({ style, mac }: { style: PaneStyle; mac: boolean }): JSX.Element {
  const cards = style === 'cards';
  const columns = isColumnLayout(style);
  const floating = style === 'floating';
  return (
    <div className={cn(
      'absolute right-[5%] top-6 w-[43%] overflow-hidden rounded-t-lg shadow-[0_5px_20px_#0002] ring-1 ring-foreground/15',
      backdropClass(style),
    )}>
      <div className={cn('flex h-5 items-center gap-1 px-2', columns && 'absolute inset-x-0 top-0')}>
        {mac && <span className="size-1 rounded-full bg-rp-love shadow-[6px_0_var(--rp-gold),12px_0_var(--rp-pine)]" />}
        <div className={cn('h-1 w-4 rounded-sm bg-primary', mac && 'ml-4')} />
        {!columns && <div className="h-0.5 w-1/6 rounded-sm bg-foreground/20" />}
        {!mac && <svg viewBox="0 0 31 5" className="ml-auto h-1 text-foreground/60" fill="none" stroke="currentColor">
          <path d="M0 3h5M13 1h4v3h-4zM26 0l5 5M26 5l5-5" />
        </svg>}
      </div>
      <div className={cn('grid h-36 grid-cols-[24%_1fr_38%]', !columns && 'pr-1.5', cards && 'gap-1 pl-1.5')}>
        <div className={cn(
          'space-y-1 px-1 pt-2',
          cards && 'rounded bg-background',
          !cards && !floating && 'border-r border-foreground/10',
          columns && 'bg-shell pt-7',
        )}>
          <div className="mb-2 ml-1 h-1 w-2/3 rounded-sm bg-foreground/45" />
          {[55, 80, 68, 48, 74, 56].map((width, i) => (
            <div key={width} className={cn('flex items-center gap-1 rounded-sm px-1 py-1', i === 1 && 'bg-primary/20')}>
              <span className={cn('size-1 shrink-0 rounded-full', i === 1 ? 'bg-primary' : 'bg-foreground/20')} />
              <span style={{ width: width + '%' }} className="h-[3px] rounded-sm bg-foreground/30" />
            </div>
          ))}
        </div>
        <div className={cn('px-[12%] pt-3', cards && 'rounded bg-background', floating && 'rounded-l bg-background')}>
          <div className="mb-3 h-1.5 w-3/4 rounded-sm bg-foreground/75" />
          <div className="mb-1.5 h-[3px] rounded-sm bg-foreground/25" />
          <div className="mb-3 h-[3px] w-4/5 rounded-sm bg-foreground/25" />
          {[70, 54, 63].map((width, i) => (
            <div key={width} className="mb-2 flex items-center gap-1.5">
              <span className={cn('size-1.5 rounded-[1px] border border-foreground/25', !i && 'border-primary bg-primary')} />
              <span style={{ width: width + '%' }} className="h-[3px] rounded-sm bg-foreground/35" />
            </div>
          ))}
        </div>
        <div className={cn(
          'space-y-1.5 bg-background p-2.5',
          columns || floating ? 'border-l border-foreground/10' : 'rounded shadow-sm',
          floating && 'rounded-r',
          columns && 'pt-7',
        )}>
          <div className="mb-3 flex items-center gap-1">
            <div className="size-1 rounded-full bg-rp-pine" />
            <div className="h-[3px] w-2/5 rounded-sm bg-foreground/50" />
          </div>
          <div className="h-[3px] w-4/5 rounded-sm bg-primary" />
          <div className="h-[3px] w-2/3 rounded-sm bg-rp-foam" />
          <div className="h-[3px] rounded-sm bg-foreground/25" />
          <div className="h-[3px] w-1/2 rounded-sm bg-rp-rose" />
          <div className="flex items-center gap-1 pt-1">
            <span className="size-1 rotate-45 border-r border-t border-primary" />
            <span className="h-1.5 w-1 bg-foreground/60" />
          </div>
        </div>
      </div>
    </div>
  );
}
