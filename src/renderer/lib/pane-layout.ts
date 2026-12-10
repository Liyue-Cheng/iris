/**
 * Pure layout vocabulary for the main window's column framing
 * (`appearance.paneStyle`). ThreePane, App and every pane header derive their
 * classes from here instead of branching on the setting inline, so the three
 * styles stay independently testable (pane-layout.test.ts) and cannot drift
 * apart.
 *
 *   cards    — three equal rounded cards on the bg-card backdrop.
 *   layered  — one base sheet; the detail column is raised on top of it.
 *   columns  — flush full-height columns with a 1px seam between them. The
 *              title row is split across the columns: the leftmost leads with
 *              the app identity + project crumb, the rightmost ends with the
 *              global actions + caption buttons, and the middle column has no
 *              title segment (its document header is the first row).
 */
import type { PaneStyle } from '@shared/types';
import { cn } from '@renderer/lib/utils';

/** A column's visual role inside the layered style. */
export type PaneRole = 'flat' | 'raised';

/** Where a column sits in the window (columns style). The leftmost column
 *  renders on the theme's darker sheet step, like a sidebar. */
export type PaneColumnEdge = 'left' | 'middle' | 'right';

export function isColumnLayout(style: PaneStyle): boolean {
  return style === 'columns';
}

/** The columns style dissolves the title bar into the panes' first rows. */
export function showsTitleBar(style: PaneStyle): boolean {
  return !isColumnLayout(style);
}

/** Backdrop painted behind the columns. */
export function backdropClass(style: PaneStyle): string {
  if (style === 'layered') return 'bg-shell';
  if (style === 'columns') return 'bg-background';
  return 'bg-card';
}

/** Outer frame wrapper: only the layered style's raised column is inset from
 *  the window edges (top / right / bottom), flush toward its resize lane. */
export function paneFrameOuterClass(style: PaneStyle, role: PaneRole): string {
  const raised = style === 'layered' && role === 'raised';
  return cn('h-full min-h-0 min-w-0', raised && 'py-1.5 pr-1.5');
}

/** Inner column surface. Both the cards and the columns style must render the
 *  SAME element tree as the layered style — only classes change — so toggling
 *  the setting never remounts a live terminal inside. */
export function paneFrameInnerClass(
  style: PaneStyle,
  role: PaneRole,
  cardClassName = 'rounded-lg',
  edge?: PaneColumnEdge,
): string {
  const layered = style === 'layered';
  const columns = style === 'columns';
  const raised = layered && role === 'raised';
  return cn(
    'h-full min-h-0 min-w-0 overflow-hidden',
    // cards: every column is its own card on the backdrop.
    !layered && !columns && cn(cardClassName, 'bg-background shadow-sm'),
    // columns: no card, no rounding, no shadow. The leftmost column sits one
    // step darker (the same per-theme --shell the layered style uses), so the
    // whole sidebar — title row, toolbar, tree — reads as one sheet; hover /
    // selection are re-derived against it. Middle and right stay flat
    // background.
    columns && (edge === 'left' ? 'bg-shell iris-on-shell' : 'bg-background'),
    raised && 'iris-raised-pane',
    // Flat columns sit on the base sheet: re-scope hover / selection /
    // inset-surface tokens to it (global.css .iris-on-shell).
    layered && !raised && 'iris-on-shell',
  );
}

export interface SeamProps {
  /** Use the next column's left border as the drag handle (layered style). */
  edge: boolean;
  /** Extra handle classes; '' when the default handle is correct. */
  className: string;
}

/** Resize handle between two columns.
 *   - columns: one always-visible 1px hairline, full height, in both gaps.
 *   - layered: two flat columns share the base sheet and need a visible
 *     hairline; next to the raised column there is no divider at all — its
 *     left border IS the handle (issue 2026-11-30).
 *   - cards: the gutter separates them; default hover hairline. */
export function seamProps(style: PaneStyle, bothFlat: boolean): SeamProps {
  if (style === 'columns') return { edge: false, className: 'after:bg-border' };
  const layered = style === 'layered';
  return {
    edge: layered && !bothFlat,
    className: layered && bothFlat ? 'after:bg-border' : '',
  };
}

/** The middle column's document header drags the window in the columns style
 *  (it is the window's first row for that column); interactive controls opt
 *  out with app-region-no-drag. */
export function dragRegionClass(style: PaneStyle): string {
  return isColumnLayout(style) ? 'app-region-drag' : '';
}
