import type { ProjectScope } from '@shared/types';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';

// The main pane mounts exactly one TerminalView. Navigation can complete
// before or after its input listener is attached, including a re-selection
// where the view never remounts.
interface TerminalTarget {
  scope: ProjectScope;
  id: string;
  focus: () => void;
}

let mounted: TerminalTarget | undefined;
let pending: { cancel: () => void; claim: () => void; restoring: boolean } | undefined;

export function registerTerminalFocus(target: TerminalTarget): () => void {
  mounted = target;
  pending?.claim();
  return () => {
    if (mounted === target) mounted = undefined;
  };
}

/** Capture the user gesture before saving, spawning or navigating. Only
 * explicit terminal actions use this path. Passive mounts never take focus. */
export async function focusTerminalAfter(
  action: (isCurrent: () => boolean) => Promise<string | undefined>,
): Promise<void> {
  pending?.cancel();
  const scope = projectScopeState.get();
  const controller = new AbortController();
  const { signal } = controller;
  let id: string | undefined;
  const isCurrent = (): boolean => !signal.aborted && !projectScopeState.isSwitching() &&
    sameProjectScope(scope, projectScopeState.get());
  const cancel = (): void => {
    if (pending === request) pending = undefined;
    controller.abort();
  };
  const request = {
    cancel,
    restoring: false,
    claim(): void {
      if (!id || mounted?.id !== id || !sameProjectScope(mounted.scope, scope)) return;
      const target = mounted;
      const allowed = isCurrent() && document.hasFocus();
      cancel();
      if (allowed) target.focus();
    },
  };
  pending = request;
  const unsubscribe = projectScopeState.subscribe(cancel);
  signal.addEventListener('abort', unsubscribe, { once: true });
  const options = { capture: true, signal };
  document.addEventListener('pointerdown', cancel, options);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' || event.key === 'Escape') cancel();
  }, options);
  window.addEventListener('blur', cancel, { signal });
  const origin = document.activeElement;
  const menu = origin?.closest('[role="menu"]');
  document.addEventListener('focusin', (event) => {
    const next = event.target;
    if (request.restoring || next === origin || !(next instanceof Element) || menu?.contains(next)) return;
    cancel();
  }, options);
  try {
    id = await action(isCurrent);
  } finally {
    if (!id || !isCurrent()) cancel();
    else request.claim();
  }
}

/** Radix restores focus synchronously after onCloseAutoFocus. For a slow
 * launch, allow that return (even from a submenu to a workspace row) without
 * treating it as a user gesture. For a fast one, keep the focus already
 * claimed by xterm. Escape without selection retains normal menu behavior. */
export function preserveTerminalFocus(event: Event): void {
  if (document.activeElement?.closest('.xterm')) {
    event.preventDefault();
    return;
  }
  const request = pending;
  if (request) {
    request.restoring = true;
    queueMicrotask(() => { request.restoring = false; });
  }
}
