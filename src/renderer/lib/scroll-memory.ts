import {
  resolveReadingPosition, saveReadingPosition,
  type ReadingAdapter, type ReadingPosition, type ReadingSample,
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
  stop(): void;
  changed(): void;
  capture(): void;
}

const scrollKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ']);

export function attachScrollMemory(options: {
  root: string;
  path: string;
  mode: Mode;
  scroller: HTMLElement;
  adapter: ReadingAdapter;
  userControlled?: boolean;
  navigation?: () => 'ordinary' | 'fragment';
  onUserInput?: () => void;
}): ScrollMemoryHandle {
  const { root, path, mode, scroller, adapter } = options;
  for (const prior of mounted) {
    if (prior.root === root && prior.path === path && prior.mode === mode) prior.stop();
  }
  const memory = memoryFor(root, path);
  let sample: ReadingSample | null = null;
  let stopped = false;
  let aligning = false;
  let protectTarget = false;
  let frame: number | null = null;
  const listeners = new AbortController();
  const measurable = (): boolean => !stopped && scroller.isConnected && scroller.clientHeight > 0;

  function cancelFrame(): void {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  }

  function override(): void {
    cancelFrame();
    aligning = false;
    protectTarget = false;
  }

  function capture(): void {
    if (!measurable() || aligning || protectTarget) return;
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
    const deadline = performance.now() + duration;
    let revealed = false;
    const step = (): void => {
      frame = null;
      if (stopped || !aligning || options.navigation?.() === 'fragment') {
        override();
        return;
      }
      if (measurable()) {
        if (target.edge) {
          const top = target.edge === 'start' ? 0 : scroller.scrollHeight - scroller.clientHeight;
          if (Math.abs(scroller.scrollTop - top) > 0.5) scroller.scrollTop = top;
        } else {
          const y = adapter.measure(target.point.pos, target.point.fraction);
          if (y !== null) {
            const delta = y - target.point.y;
            if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
          } else if (!revealed) {
            revealed = true;
            adapter.reveal(target.point.pos);
          }
        }
      }
      if (performance.now() < deadline) frame = requestAnimationFrame(step);
      else aligning = false;
      // Until the next deliberate action, keep the intended anchor. A
      // delayed scroll event from a clamped write must never replace it.
    };
    step();
  }

  function takeControl(event: Event): void {
    if (event instanceof KeyboardEvent && !scrollKeys.has(event.key)) return;
    override();
    options.onUserInput?.();
    scheduleCapture();
  }

  function changed(): void {
    // The editor may still be inside a transaction. Read its new layout on
    // the next frame, without taking over the caret or the undo history.
    override();
    scheduleCapture();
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
    if (event.target instanceof Node && !scroller.contains(event.target)) {
      capture();
      if (!aligning && !protectTarget && sample && scroller.contains(document.activeElement)) {
        align(sample, 100);
      }
    }
  }, events);

  const saved = memory[mode];
  if (options.userControlled) {
    scheduleCapture();
  } else if (options.navigation?.() === 'fragment') {
    scroller.scrollTop = 0;
  } else if (saved) {
    const model = adapter.model();
    const target = resolveReadingPosition(saved, model);
    if (target) {
      // The target in the new version may already have moved. Keep that
      // logical point through intermediate clamping or another rapid switch.
      if (saved.version !== model.version()) sample = { ...target, model };
      align(target, 1000);
    } else {
      delete memory[mode];
      scroller.scrollTop = 0;
      scheduleCapture();
    }
  } else {
    scroller.scrollTop = 0;
    scheduleCapture();
  }
  return { stop, override, capture, changed };
}
