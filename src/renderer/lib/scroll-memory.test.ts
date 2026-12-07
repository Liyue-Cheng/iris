/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  attachScrollMemory, captureReadingPosition, forgetReadingPositions, getSourcePreference,
  moveReadingPositions, setSourcePreference,
} from './scroll-memory';
import type { ReadingModel } from './reading-position';

const model: ReadingModel = {
  version: () => 'one', blockAt: () => null, blocks: () => [],
};
const root = '/project';
const path = 'section/doc.md';

function mount(
  maxTop = 2000, docPath = path, project = root,
  options: {
    onPositioned?: () => void;
    onPositionError?: (error: Error) => void;
    navigation?: () => 'ordinary' | 'fragment';
    virtual?: boolean;
    clientHeight?: () => number;
    edgeRendered?: () => boolean;
    viewportReady?: () => boolean;
  } = {},
) {
  const scroller = document.createElement('div');
  document.body.append(scroller);
  let top = 0;
  Object.defineProperties(scroller, {
    clientHeight: { get: options.clientHeight ?? (() => 100) },
    scrollHeight: { get: () => maxTop + 100 },
    scrollTop: {
      get: () => scroller.isConnected ? top : 0,
      set: (n: number) => { top = Math.min(maxTop, Math.max(0, n)); },
    },
  });
  let materialized = !options.virtual;
  const reveal = vi.fn(() => { materialized = true; });
  const handle = attachScrollMemory({
    ...options,
    root: project, path: docPath, mode: 'wysiwyg', scroller,
    adapter: {
      model: () => model, point: () => ({ pos: top, y: 0 }),
      measure: pos => materialized ? pos - top : null, reveal,
      ...(options.edgeRendered && { edgeRendered: options.edgeRendered }),
    },
  });
  return { handle, scroller, reveal, grow: () => { maxTop = 2000; } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  forgetReadingPositions(root, 'section');
  forgetReadingPositions('/other', 'section');
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function leaveAt(top: number): void {
  const { handle, scroller } = mount();
  scroller.scrollTop = top;
  scroller.dispatchEvent(new Event('scroll'));
  vi.advanceTimersByTime(32);
  scroller.remove();
  handle.stop();
}

it('keeps the last live position through detach, temporary clamping and another immediate detach', () => {
  leaveAt(600);
  const short = mount(100);
  expect(short.scroller.scrollTop).toBe(100);
  short.scroller.remove();
  short.handle.stop();
  const next = mount(100);
  vi.advanceTimersByTime(100);
  next.grow();
  vi.advanceTimersByTime(32);
  expect(next.scroller.scrollTop).toBe(600);
});

it('publishes a virtual anchor in the mount task if revealing it materializes the line', () => {
  leaveAt(600);
  const onPositioned = vi.fn();
  const next = mount(2000, path, root, { onPositioned, virtual: true });
  expect(next.reveal).toHaveBeenCalledOnce();
  expect(next.scroller.scrollTop).toBe(600);
  expect(onPositioned).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1100);
  expect(onPositioned).toHaveBeenCalledOnce();
});

it('withholds presentation while the target is clamped offscreen and ignores a superseded mount', () => {
  leaveAt(600);
  const stale = vi.fn();
  const first = mount(100, path, root, { onPositioned: stale });
  vi.advanceTimersByTime(100);
  expect(stale).not.toHaveBeenCalled();
  const onPositioned = vi.fn();
  const next = mount(100, path, root, { onPositioned });
  first.grow();
  next.grow();
  vi.advanceTimersByTime(32);
  expect(next.scroller.scrollTop).toBe(600);
  expect(onPositioned).toHaveBeenCalledOnce();
  expect(stale).not.toHaveBeenCalled();
});

it('leaves the initial presentation to an explicit fragment until its landing is known', () => {
  leaveAt(600);
  const onPositioned = vi.fn();
  const fragment = mount(2000, path, root, { onPositioned, navigation: () => 'fragment' });
  vi.advanceTimersByTime(1100);
  expect(onPositioned).not.toHaveBeenCalled();
  fragment.handle.override();
  fragment.scroller.scrollTop = 900;
  fragment.handle.present();
  fragment.handle.capture();
  expect(onPositioned).toHaveBeenCalledOnce();
});

it('holds a positioned document until its embedded content can paint and remeasures the landing', () => {
  leaveAt(600);
  let ready = false;
  const onPositioned = vi.fn();
  const next = mount(2000, path, root, { onPositioned, viewportReady: () => ready });
  vi.advanceTimersByTime(1200);
  expect(onPositioned).not.toHaveBeenCalled();
  next.scroller.scrollTop = 500;
  ready = true;
  vi.advanceTimersByTime(32);
  expect(next.scroller.scrollTop).toBe(600);
  expect(onPositioned).toHaveBeenCalledOnce();
});

it('reapplies the latest fragment after widget layout without reviving an earlier landing', () => {
  let ready = false;
  const onPositioned = vi.fn();
  const next = mount(2000, path, root, { onPositioned, navigation: () => 'fragment', viewportReady: () => ready });
  let headingY = 500;
  next.handle.present(() => { next.scroller.scrollTop = 300; });
  next.handle.override();
  next.handle.present(() => { next.scroller.scrollTop = headingY; });
  headingY = 540;
  ready = true;
  vi.advanceTimersByTime(32);
  expect(next.scroller.scrollTop).toBe(540);
  expect(onPositioned).toHaveBeenCalledOnce();
});

it('opens at the intended position if an optional widget stalls', () => {
  leaveAt(600);
  const onPositioned = vi.fn();
  const next = mount(2000, path, root, { onPositioned, viewportReady: () => false });
  vi.advanceTimersByTime(2500);
  expect(next.scroller.scrollTop).toBe(600);
  expect(onPositioned).toHaveBeenCalledOnce();
});

it('waits for an initially collapsed pane before spending its layout budget', () => {
  leaveAt(600);
  let height = 0;
  let notifySize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifySize = callback; }
    observe() {}
    disconnect() {}
  });
  const onPositioned = vi.fn();
  const next = mount(2000, path, root, { clientHeight: () => height, onPositioned });
  vi.advanceTimersByTime(1500);
  expect(onPositioned).not.toHaveBeenCalled();
  height = 100;
  notifySize();
  expect(next.scroller.scrollTop).toBe(600);
  expect(onPositioned).toHaveBeenCalledOnce();
});

it('reports a layout failure if even the fallback first line cannot be displayed', () => {
  leaveAt(600);
  const onPositioned = vi.fn();
  const onPositionError = vi.fn();
  const next = mount(100, path, root, { edgeRendered: () => false, onPositioned, onPositionError });
  vi.advanceTimersByTime(1100);
  expect(onPositionError).toHaveBeenCalledOnce();
  expect(onPositioned).not.toHaveBeenCalled();
  next.grow();
  vi.advanceTimersByTime(1000);
  expect(next.scroller.scrollTop).toBe(0);
  expect(onPositioned).not.toHaveBeenCalled();
});

it('cancels correction on user input and records the new position', () => {
  leaveAt(600);
  const { scroller, handle } = mount();
  scroller.dispatchEvent(new Event('wheel'));
  scroller.scrollTop = 815;
  scroller.dispatchEvent(new Event('scroll'));
  vi.advanceTimersByTime(1200);
  expect(scroller.scrollTop).toBe(815);
  scroller.remove();
  handle.stop();
  expect(mount().scroller.scrollTop).toBe(815);
});

it('retains the intended position if layout stays clamped until after the deadline', () => {
  leaveAt(600);
  const small = mount(100);
  vi.advanceTimersByTime(1100);
  small.scroller.dispatchEvent(new Event('scroll'));
  small.handle.stop();
  expect(mount().scroller.scrollTop).toBe(600);
});

it('samples immediately before programmatic navigation, even before a scroll event is delivered', () => {
  const old = mount();
  old.scroller.scrollTop = 530;
  captureReadingPosition(root, path);
  old.scroller.remove();
  old.handle.stop();
  expect(mount().scroller.scrollTop).toBe(530);
});

it('bounds session memory and follows simultaneous moves without losing either preference', () => {
  for (let i = 0; i < 129; i++) setSourcePreference(root, 'section/' + i, true);
  expect(getSourcePreference(root, 'section/0')).toBe(false);
  expect(getSourcePreference(root, 'section/1')).toBe(true);
  setSourcePreference(root, 'section/2', false);
  moveReadingPositions(root, [
    { from: 'section/1', to: 'section/2' }, { from: 'section/2', to: 'section/1' },
  ]);
  expect(getSourcePreference(root, 'section/1')).toBe(false);
  expect(getSourcePreference(root, 'section/2')).toBe(true);
});

it('isolates project roots and retires live writers during document moves and section deletion', () => {
  leaveAt(600);
  setSourcePreference(root, path, true);
  const old = mount();
  expect(mount(2000, path, '/other').scroller.scrollTop).toBe(0);
  const newPath = 'section/moved.md';
  moveReadingPositions(root, [{ from: path, to: newPath }]);
  old.handle.stop();
  expect(mount().scroller.scrollTop).toBe(0);
  expect(getSourcePreference(root, path)).toBe(false);
  expect(getSourcePreference(root, newPath)).toBe(true);
  expect(mount(2000, newPath).scroller.scrollTop).toBe(600);
  forgetReadingPositions(root, 'section');
  expect(mount(2000, newPath).scroller.scrollTop).toBe(0);
  expect(getSourcePreference(root, newPath)).toBe(false);
});
