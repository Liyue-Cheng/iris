import { describe, expect, it } from 'vitest';
import {
  backdropClass,
  docHeaderSurfaceClass,
  dragRegionClass,
  isColumnLayout,
  paneFrameInnerClass,
  paneFrameOuterClass,
  rightAreaInnerClass,
  rightAreaOuterClass,
  seamProps,
  showsTitleBar,
  usesShellBackdrop,
} from './pane-layout';

describe('showsTitleBar', () => {
  it('keeps the title bar for the two classic styles', () => {
    expect(showsTitleBar('cards')).toBe(true);
    expect(showsTitleBar('layered')).toBe(true);
  });

  it('drops the title bar in the columns style', () => {
    expect(showsTitleBar('columns')).toBe(false);
    expect(isColumnLayout('columns')).toBe(true);
    expect(isColumnLayout('layered')).toBe(false);
  });
});

describe('backdropClass', () => {
  it('picks one backdrop per style', () => {
    expect(backdropClass('cards')).toBe('bg-card');
    expect(backdropClass('layered')).toBe('bg-shell');
    expect(backdropClass('columns')).toBe('bg-background');
  });
});

describe('paneFrameOuterClass', () => {
  it('insets only the layered raised column', () => {
    expect(paneFrameOuterClass('layered', 'raised')).toContain('py-1.5');
    expect(paneFrameOuterClass('layered', 'raised')).toContain('pr-1.5');
    expect(paneFrameOuterClass('layered', 'flat')).not.toContain('py-1.5');
    // The columns style is flush: no inset even for a "raised" role.
    expect(paneFrameOuterClass('columns', 'raised')).not.toContain('py-1.5');
    expect(paneFrameOuterClass('cards', 'raised')).not.toContain('py-1.5');
  });
});

describe('paneFrameInnerClass', () => {
  it('cards: every column is a rounded card with a shadow', () => {
    const cls = paneFrameInnerClass('cards', 'flat');
    expect(cls).toContain('bg-background');
    expect(cls).toContain('shadow-sm');
    expect(cls).toContain('rounded-lg');
    expect(cls).not.toContain('iris-raised-pane');
    expect(cls).not.toContain('iris-on-shell');
  });

  it('cards: honours a custom card radius', () => {
    expect(paneFrameInnerClass('cards', 'flat', 'rounded-xl')).toContain('rounded-xl');
  });

  it('layered: the raised column is the only framed surface', () => {
    const raised = paneFrameInnerClass('layered', 'raised');
    expect(raised).toContain('iris-raised-pane');
    expect(raised).not.toContain('iris-on-shell');
    expect(raised).not.toContain('shadow-sm');

    const flat = paneFrameInnerClass('layered', 'flat');
    expect(flat).toContain('iris-on-shell');
    expect(flat).not.toContain('iris-raised-pane');
    expect(flat).not.toContain('bg-background');
    expect(flat).not.toContain('rounded-lg');
  });

  it('columns: the leftmost column is the darker sheet, others are background', () => {
    const left = paneFrameInnerClass('columns', 'flat', 'rounded-lg', 'left');
    expect(left).toContain('bg-shell');
    expect(left).toContain('iris-on-shell');
    expect(left).not.toContain('bg-background');

    for (const edge of ['middle', 'right'] as const) {
      const cls = paneFrameInnerClass('columns', 'flat', 'rounded-lg', edge);
      expect(cls).toContain('bg-background');
      expect(cls).not.toContain('bg-shell');
    }

    // The edge only means something in the columns style.
    expect(paneFrameInnerClass('layered', 'flat', 'rounded-lg', 'left')).not.toContain('bg-shell');
    expect(paneFrameInnerClass('cards', 'flat', 'rounded-lg', 'left')).not.toContain('bg-shell');
  });

  it('columns: one flat background surface, no card chrome', () => {
    const cls = paneFrameInnerClass('columns', 'raised');
    expect(cls).toContain('bg-background');
    expect(cls).not.toContain('shadow');
    expect(cls).not.toContain('rounded');
    expect(cls).not.toContain('iris-raised-pane');
    // No base sheet exists in this style, so the on-shell token overrides
    // must not be applied (they would re-derive hover against a sheet).
    expect(cls).not.toContain('iris-on-shell');
  });
});

describe('seamProps', () => {
  it('columns: one always-visible hairline in both gaps', () => {
    expect(seamProps('columns', true)).toEqual({ edge: false, className: 'after:bg-border' });
    expect(seamProps('columns', false)).toEqual({ edge: false, className: 'after:bg-border' });
  });

  it('layered: hairline between flat columns, edge handle against the raised one', () => {
    expect(seamProps('layered', true)).toEqual({ edge: false, className: 'after:bg-border' });
    expect(seamProps('layered', false)).toEqual({ edge: true, className: '' });
  });

  it('cards: the gutter separates the columns, default hover hairline', () => {
    expect(seamProps('cards', true)).toEqual({ edge: false, className: '' });
    expect(seamProps('cards', false)).toEqual({ edge: false, className: '' });
  });
});

describe('dragRegionClass', () => {
  it('the middle column header drags only in the columns style', () => {
    expect(dragRegionClass('columns')).toBe('app-region-drag');
    expect(dragRegionClass('layered')).toBe('');
    expect(dragRegionClass('cards')).toBe('');
  });
});

describe('floating style', () => {
  it('shares the base sheet backdrop and title bar with layered', () => {
    expect(backdropClass('floating')).toBe('bg-shell');
    expect(usesShellBackdrop('floating')).toBe(true);
    expect(usesShellBackdrop('layered')).toBe(true);
    expect(usesShellBackdrop('cards')).toBe(false);
    expect(usesShellBackdrop('columns')).toBe(false);
    expect(showsTitleBar('floating')).toBe(true);
  });

  it('raises the whole right area as one inset sheet', () => {
    expect(rightAreaOuterClass('floating')).toContain('py-1.5');
    expect(rightAreaOuterClass('floating')).toContain('pr-1.5');
    expect(rightAreaInnerClass('floating')).toContain('iris-raised-pane');
    for (const style of ['cards', 'layered', 'columns'] as const) {
      expect(rightAreaOuterClass(style)).not.toContain('py-1.5');
      expect(rightAreaInnerClass(style)).not.toContain('iris-raised-pane');
    }
  });

  it('columns inside the sheet are flush background; the left pane stays on the shell', () => {
    for (const role of ['flat', 'raised'] as const) {
      expect(paneFrameOuterClass('floating', role)).not.toContain('py-1.5');
      for (const edge of ['middle', 'right'] as const) {
        const cls = paneFrameInnerClass('floating', role, 'rounded-lg', edge);
        expect(cls).toContain('bg-background');
        expect(cls).not.toContain('iris-raised-pane');
        expect(cls).not.toContain('iris-on-shell');
        expect(cls).not.toContain('rounded-lg');
      }
    }
    const left = paneFrameInnerClass('floating', 'flat', 'rounded-lg', 'left');
    expect(left).toContain('iris-on-shell');
    expect(left).not.toContain('bg-background');
  });

  it('no divider beside the sheet, a hairline inside it', () => {
    expect(seamProps('floating', true, 'outer')).toEqual({ edge: true, className: '' });
    expect(seamProps('floating', false, 'outer')).toEqual({ edge: true, className: '' });
    expect(seamProps('floating', false, 'inner')).toEqual({ edge: false, className: 'after:bg-border' });
  });
});

describe('docHeaderSurfaceClass', () => {
  it('drops the header tint only in the floating style', () => {
    expect(docHeaderSurfaceClass('floating')).toBe('');
    for (const style of ['cards', 'layered', 'columns'] as const) {
      expect(docHeaderSurfaceClass(style)).toBe('bg-card/30');
    }
  });
});
