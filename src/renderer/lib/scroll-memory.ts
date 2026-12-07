import {
  resolveReadingPosition, saveReadingPosition,
  type ReadingAdapter, type ReadingModel, type ReadingPoint, type ReadingPosition, type ReadingSample,
} from './reading-position';

type Mode = 'source' | 'wysiwyg';
interface DocumentMemory {
  root: string;
  path: string;
  sourcePreferred?: boolean;
  source?: ReadingPosition;
  wysiwyg?: ReadingPosition;
}

const documents = new Map<string, DocumentMemory>();
const mounted = new Set<{ root: string; path: string; mode: Mode; stop(): void; capture(): void }>();
const documentKey = (root: string, path: string): string => JSON.stringify([root, path]);
const limit = 128;

function keep(memory: DocumentMemory): void {
  const key = documentKey(memory.root, memory.path);
  documents.delete(key);
  documents.set(key, memory);
  if (documents.size > limit) documents.delete(documents.keys().next().value!);
}

function memoryFor(root: string, path: string): DocumentMemory {
  const memory = documents.get(documentKey(root, path)) ?? { root, path };
  keep(memory);
  return memory;
}

export function getSourcePreference(root: string, path: string): boolean {
  return documents.get(documentKey(root, path))?.sourcePreferred ?? false;
}

export function setSourcePreference(root: string, path: string, useSource: boolean): void {
  memoryFor(root, path).sourcePreferred = useSource;
}

/** A store-driven remount may precede the next scroll/animation frame. */
export function captureReadingPosition(root: string, path: string): void {
  for (const live of mounted) if (live.root === root && live.path === path) live.capture();
}

/** Allow unchanged Crepe documents to be positioned as soon as create()
 * resolves. Compare quotes only after its initialization plugins settle. */
export function requiresSettledReadingModel(root: string, path: string, mode: Mode, model: ReadingModel): boolean {
  for (const live of mounted) {
    if (live.root === root && live.path === path && live.mode === mode) return true;
  }
  const saved = documents.get(documentKey(root, path))?.[mode];
  return !!saved && model.version() !== saved.version;
}

export function moveReadingPositions(root: string, moves: readonly { from: string; to: string }[]): void {
  const paths = new Set(moves.flatMap(({ from, to }) => [from, to]));
  for (const live of mounted) {
    if (live.root === root && paths.has(live.path)) {
      live.capture();
      live.stop();
    }
  }
  const moved = moves.map(({ from, to }) => ({ to, memory: documents.get(documentKey(root, from)) }));
  for (const path of paths) documents.delete(documentKey(root, path));
  for (const { to, memory } of moved) if (memory) keep({ ...memory, path: to });
}

export function forgetReadingPositions(root: string, path: string): void {
  const matches = (doc: { root: string; path: string }): boolean =>
    doc.root === root && (doc.path === path || doc.path.startsWith(path + '/'));
  for (const live of mounted) if (matches(live)) live.stop();
  for (const [key, doc] of documents) if (matches(doc)) documents.delete(key);
}

export interface ScrollMemoryHandle {
  override(): void;
  present(land?: () => void): void;
  stop(): void;
  changed(): void;
  capture(): void;
}

const scrollKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ']);

/** At either end of a document the requested Y may be physically
 * unreachable. In that case the target must still be in the viewport. */
function pointIsInPlace(scroller: HTMLElement, wanted: number, actual: number | null): boolean {
  if (actual === null) return false;
  const residual = actual - wanted;
  if (Math.abs(residual) <= 1) return true;
  const atLimit = residual < 0 ? scroller.scrollTop <= 1
    : scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
  return atLimit && actual >= Math.min(0, wanted) - 1 && actual <= scroller.clientHeight;
}

export function attachScrollMemory(options: {
  root: string;
  path: string;
  mode: Mode;
  scroller: HTMLElement;
  adapter: ReadingAdapter;
  userControlled?: boolean;
  navigation?: () => 'ordinary' | 'fragment';
  onUserInput?: () => void;
  viewportReady?: () => boolean;
  onPositioned?: () => void;
  onPositionError?: (error: Error) => void;
}): ScrollMemoryHandle {
  const { root, path, mode, scroller, adapter } = options;
  for (const prior of mounted) {
    if (prior.root === root && prior.path === path && prior.mode === mode) prior.stop();
  }
  const memory = memoryFor(root, path);
  let sample: ReadingSample | null = null;
  let stopped = false;
  let presented = false;
  let aligning = false;
  let protectTarget = false;
  let contentDeadline: number | null = null;
  let frame: number | null = null;
  let sizeObserver: ResizeObserver | null = null;
  const listeners = new AbortController();
  const measurable = (): boolean => !stopped && scroller.isConnected && scroller.clientHeight > 0;

  function tryPresent(): boolean {
    if (stopped || presented) return true;
    if (options.viewportReady?.() === false) {
      // A clipped widget or stalled optional preview must not prevent the
      // document from opening. Keep its requested landing on that fallback.
      contentDeadline ??= performance.now() + 2000;
      if (performance.now() < contentDeadline) return false;
    }
    presented = true;
    // Tab can enter from the header without a keydown inside this scroller.
    // Let the browser reveal the focused caret, including on the next frame.
    scroller.addEventListener('focusin', takeControl, events);
    options.onPositioned?.();
    return true;
  }

  // Fixed landings (including fragments) also need to be reapplied after
  // the embedded editors replace their placeholders.
  function present(land?: () => void): void {
    if (stopped) return;
    if (!presented && !measurable()) {
      waitForSize(() => present(land));
      return;
    }
    land?.();
    if (tryPresent()) return;
    cancelFrame();
    frame = requestAnimationFrame(() => {
      frame = null;
      present(land);
      scheduleCapture();
    });
  }

  // A collapsed pane cannot provide display coordinates. Resume at its real
  // size without spending the first-layout budget or publishing empty DOM.
  function waitForSize(resume: () => void): void {
    if (sizeObserver || stopped) return;
    sizeObserver = new ResizeObserver(() => {
      if (!measurable()) return;
      sizeObserver?.disconnect();
      sizeObserver = null;
      resume();
    });
    sizeObserver.observe(scroller);
  }

  function presentAtStart(): void {
    if (!measurable()) {
      waitForSize(presentAtStart);
      return;
    }
    scroller.scrollTop = 0;
    if (adapter.edgeRendered?.('start') === false) {
      adapter.reveal(0);
      scroller.scrollTop = 0;
      if (!adapter.edgeRendered('start')) {
        options.onPositionError?.(new Error('The editor could not display its first line.'));
        return;
      }
    }
    present(() => { scroller.scrollTop = 0; });
  }

  function cancelFrame(): void {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    sizeObserver?.disconnect();
    sizeObserver = null;
  }

  function override(): void {
    cancelFrame();
    aligning = false;
    protectTarget = false;
    contentDeadline = null;
  }

  function capture(): void {
    if (!presented || !measurable() || aligning || protectTarget || scroller.closest('[inert]')) return;
    const point = adapter.point();
    if (!point) return;
    const maxTop = scroller.scrollHeight - scroller.clientHeight;
    const edge = scroller.scrollTop <= 1 ? 'start' : maxTop - scroller.scrollTop <= 1 ? 'end' : null;
    sample = { point, edge, model: adapter.model() };
  }

  function scheduleCapture(): void {
    if (stopped || aligning || protectTarget || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      capture();
    });
  }

  // Geometry can move even while the scroll container and total content
  // height stay constant. Measure just the resolved point once per frame for
  // a bounded interval, including virtualized CM lines and late media layout.
  function align(target: Omit<ReadingSample, 'model'>, duration: number): void {
    cancelFrame();
    aligning = true;
    protectTarget = true;
    let deadline: number | null = null;
    let revealed = false;
    const placePoint = (point: ReadingPoint): void => {
      let y = adapter.measure(point.pos, point.fraction);
      if (y === null && !revealed) {
        revealed = true;
        adapter.reveal(point.pos);
        // CM can materialize the requested range during this geometry read,
        // before the browser paints its provisional top viewport.
        y = adapter.measure(point.pos, point.fraction);
      }
      if (y === null) return;
      const delta = y - point.y;
      if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
      if (!presented && pointIsInPlace(scroller, point.y, adapter.measure(point.pos, point.fraction))) tryPresent();
    };

    const step = (): void => {
      frame = null;
      if (stopped || !aligning || options.navigation?.() === 'fragment') {
        override();
        return;
      }
      if (!presented && !measurable()) {
        waitForSize(step);
        return;
      }
      deadline ??= performance.now() + duration;
      if (measurable()) {
        if (target.edge) {
          const top = target.edge === 'start' ? 0 : scroller.scrollHeight - scroller.clientHeight;
          if (Math.abs(scroller.scrollTop - top) > 0.5) scroller.scrollTop = top;
          if (!presented && (adapter.edgeRendered?.(target.edge) ?? true)) tryPresent();
        } else placePoint(target.point);
      }
      const until = presented ? deadline : Math.max(deadline, contentDeadline ?? 0);
      if (performance.now() < until) frame = requestAnimationFrame(step);
      else {
        aligning = false;
        // Time elapsed is not evidence of a valid paint. A collapsed object
        // may still have a measurable model position at its leading edge.
        // If all placement attempts failed, use the same explicit start
        // landing as an unavailable quote and do not jump later.
        if (!presented && target.point.fraction !== undefined) {
          placePoint({ pos: target.point.pos, y: target.point.y });
        }
        if (!presented) presentAtStart();
      }
      // Until the next deliberate action, keep the intended anchor. A
      // delayed scroll event from a clamped write must never replace it.
    };
    step();
  }

  function takeControl(event: Event): void {
    if (event instanceof KeyboardEvent && !scrollKeys.has(event.key)) return;
    override();
    options.onUserInput?.();
    present();
    scheduleCapture();
  }

  function changed(): void {
    // The editor may still be inside a transaction. Read its new layout on
    // the next frame, without taking over the caret or the undo history.
    override();
    if (!presented && !stopped) {
      frame = requestAnimationFrame(() => {
        frame = null;
        if (!stopped && !presented) restoreInitial();
      });
    } else scheduleCapture();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    cancelFrame();
    listeners.abort();
    mounted.delete(live);
    // Passive React cleanup can run after DOM removal. The last live
    // sample retains its immutable model; no geometry is read on teardown.
    if (sample) {
      memory[mode] = saveReadingPosition(sample);
      keep(memory);
      sample = null;
    }
  }
  const live = { root, path, mode, stop, capture };
  mounted.add(live);
  const events = { passive: true, capture: true, signal: listeners.signal };
  scroller.addEventListener('scroll', scheduleCapture, { passive: true, signal: listeners.signal });
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'beforeinput', 'compositionstart']) {
    scroller.addEventListener(event, takeControl, events);
  }

  // Capture before React can remove the element when a sidebar button is
  // pressed. Briefly hold the viewport when the editor yields keyboard focus.
  document.addEventListener('pointerdown', (event) => {
    if (event.target instanceof Node && !scroller.contains(event.target) && !scroller.closest('[inert]')) {
      capture();
      if (!aligning && !protectTarget && sample && scroller.contains(document.activeElement)) {
        align(sample, 100);
      }
    }
  }, events);

  function restoreInitial(): void {
    const saved = memory[mode];
    if (options.userControlled) {
      present();
      scheduleCapture();
    } else if (options.navigation?.() === 'fragment') {
      scroller.scrollTop = 0;
    } else {
      if (saved) {
        const model = adapter.model();
        const target = resolveReadingPosition(saved, model);
        if (target) {
          // Preserve the resolved logical point through temporary clamping.
          if (saved.version !== model.version()) sample = { ...target, model };
          align(target, 1000);
          return;
        }
        delete memory[mode];
        sample = null;
      }
      presentAtStart();
      scheduleCapture();
    }
  }
  restoreInitial();
  return { stop, override, present, capture, changed };
}
