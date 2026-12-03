/**
 * @file stores/project-store.ts
 * @purpose Projection store for the open project: scan result, raw tree,
 *   selected doc + content. Pure "reflect the world" side (CQRS): state
 *   arrives from project.open's commit, from fs-interrupt-driven rescans
 *   and from read queries. Nothing here mutates the world.
 */
import { useSyncExternalStore } from 'react';
import type {
  DocContent,
  DocMove,
  DocType,
  FsIrisChangedEvent,
  IrisScanResult,
  ProjectOpenResult,
  ProjectScope,
  RawTreeNode,
  ScanReason,
  TerminalSessionInfo,
} from '@shared/types';
import { isIncompleteScan, mergeIncompleteScan } from '@shared/scan-merge';
import { CHANNELS } from '@shared/protocol';
import { editorStore } from './editor-store';
import { sessionAnchorKey, sessionStore, workspaceAnchorKey } from './session-store';
import { projectScopeState, sameProjectScope } from './project-scope-state';
import { sessionViewStore } from './session-view-store';
import { terminalSessionKey } from '@renderer/lib/session-projection';
import { healthStore } from './health-store';
import { createProjectRequestTracker } from '@renderer/lib/project-request';
import { findDocByPath, workspaceExists } from '@renderer/lib/doc-utils';
import {
  DEFAULT_WORKSPACE_PATH,
  docPath,
  parentSectionPath,
  parseDocPath,
  sectionLeafName,
  workspaceOf,
} from '@shared/layout';
import { documentNavigationStore } from './document-navigation-store';
import {
  leftPanePrefs,
  reconcileDirectoryPrefs,
  reconcileLensPrefs,
  type LeftPaneMode,
} from '@renderer/lib/left-pane-prefs';

export type ProjectPhase = 'idle' | 'opening' | 'ready' | 'error';

/** What the middle pane shows: a single doc, a type-level collection
 *  (issue panel etc.), a workspace's todo panel, the default workspace hub
 *  (the special root node, E-4), or a peer workspace hub — both hubs give
 *  the terminal the full width. Collections and todos are always scoped to
 *  exactly one workspace (layout v2: no "all workspaces" aggregate). */
export type MainView =
  | { kind: 'doc'; path: string | null }
  | { kind: 'todos'; workspacePath: string }
  | { kind: 'root' }
  | { kind: 'workspace'; path: string };

export type CollectionView = {
  kind: 'collection';
  type: DocType;
  workspacePath: string;
  selectedPath: string | null;
  returnTo: MainView;
  returnWorkspacePath: string | null;
  returnEntry: { type: DocType; workspacePath: string };
};

export type MiddleView = MainView | CollectionView;

export interface ProjectState {
  phase: ProjectPhase;
  /** Human-readable open failure (lastRoot vanished, not a directory…). */
  error: string | null;
  scope: ProjectScope | null;
  scan: IrisScanResult | null;
  rawTree: RawTreeNode | null;
  docLoading: boolean;
  docError: string | null;
  view: MiddleView;
}

let state: ProjectState = {
  phase: 'idle',
  error: null,
  scope: null,
  scan: null,
  rawTree: null,
  docLoading: false,
  docError: null,
  view: { kind: 'root' },
};

const subscribers = new Set<() => void>();

function setState(patch: Partial<ProjectState>): void {
  state = { ...state, ...patch };
  subscribers.forEach((cb) => cb());
}

/**
 * Scan coordination, bound to one project scope (root + generation).
 *
 * Every trigger — fs events, watcher resyncs, focus, the periodic
 * reconciler, retries, explicit rescans — goes through `requestScan`. A
 * request while a scan of the same scope runs marks the lane dirty and
 * joins it; the lane then scans again until nothing is pending. A scope
 * change abandons the old lane, so a slow scan of project A can neither
 * swallow nor consume a refresh owed to project B (issue 2026-12-02).
 */
interface ScanLane {
  scope: ProjectScope;
  inFlight: Promise<void> | null;
  dirty: boolean;
  force: boolean;
  reason: ScanReason;
  retryAttempt: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
}

/** Automatic retries after a failed or incomplete scan. */
const SCAN_RETRY_DELAYS_MS = [500, 2_000, 5_000] as const;
/**
 * Requests join the scan in flight, so one scan that never answered would
 * freeze the projection. Past this bound it counts as failed (and retried);
 * its late answer is ignored.
 */
const SCAN_TIMEOUT_MS = 30_000;

class ScanTimeoutError extends Error {
  constructor() {
    super(`Project scan did not answer within ${SCAN_TIMEOUT_MS / 1000} s`);
    this.name = 'ScanTimeoutError';
  }
}

function withScanTimeout<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScanTimeoutError()), SCAN_TIMEOUT_MS);
  });
  // The losing request may still settle later; never leave it unhandled.
  request.catch(() => undefined);
  return Promise.race([request, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

let scanLane: ScanLane | null = null;

/**
 * A file-system event for a scope that is not (yet) committed in this
 * renderer — it arrived while the project was opening/restoring. The open
 * commit replays it as one rescan when the scopes match.
 */
let pendingOpenRefresh: ProjectScope | null = null;

type ScanOutcome = 'complete' | 'incomplete' | 'failed' | 'stale';

let navigationIntent = 0;
const collectionSelectionByScope = new Map<string, string>();
let todosReturnTarget: {
  view: Exclude<MiddleView, { kind: 'todos' }>;
  workspacePath: string | null;
} | null = null;

function collectionScopeKey(type: DocType, workspacePath: string): string {
  return `${state.scope?.root ?? ''}\u0000${type}\u0000${workspacePath}`;
}

/** Workspaces of the current projection (empty before the first scan). */
function currentWorkspaces(): IrisScanResult['workspaces'] {
  return state.scan?.workspaces ?? [];
}

/** Hub view for a workspace path: the default workspace is the root node. */
function hubView(workspacePath: string): MainView {
  return workspacePath === DEFAULT_WORKSPACE_PATH
    ? { kind: 'root' }
    : { kind: 'workspace', path: workspacePath };
}

/** The workspace the current view belongs to (default when none). */
export function workspaceOfView(view: MiddleView): string {
  if (view.kind === 'workspace') return view.path;
  if (view.kind === 'collection' || view.kind === 'todos') return view.workspacePath;
  if (view.kind === 'doc' && view.path) {
    return findDocByPath(currentWorkspaces(), view.path)?.workspacePath
      ?? workspaceOf(view.path)
      ?? DEFAULT_WORKSPACE_PATH;
  }
  return DEFAULT_WORKSPACE_PATH;
}

function changeRemovesPath(
  path: string,
  changes: FsIrisChangedEvent['changes'],
): boolean {
  const restored = new Set(
    changes
      .filter((change) => change.kind === 'add' || change.kind === 'change')
      .map((change) => change.path),
  );
  return changes.some(
    (change) =>
      (change.kind === 'unlink' && change.path === path && !restored.has(path)) ||
      (change.kind === 'unlinkDir' &&
        (path === change.path || path.startsWith(`${change.path.replace(/\/+$/, '')}/`))),
  );
}

function selectedPathForView(view: MiddleView): string | null {
  if (view.kind === 'doc') return view.path;
  if (view.kind === 'collection') return view.selectedPath;
  return null;
}

function terminalSessionId(sessionKey: string | null): string | null {
  return sessionKey?.startsWith('terminal:') ? sessionKey.slice('terminal:'.length) : null;
}

function fallbackWorkspacePath(
  sessions: readonly Pick<TerminalSessionInfo, 'workspacePath'>[],
  scan: IrisScanResult | null,
): string {
  const candidate = sessions.find((session) => session.workspacePath)?.workspacePath ?? DEFAULT_WORKSPACE_PATH;
  if (candidate === DEFAULT_WORKSPACE_PATH || !scan || workspaceExists(scan.workspaces, candidate)) {
    return candidate;
  }
  return DEFAULT_WORKSPACE_PATH;
}

const scanRequests = createProjectRequestTracker();
const rawRequests = createProjectRequestTracker();

class IncompleteScanError extends Error {
  constructor(readonly issues: NonNullable<IrisScanResult['completeness']>['issues']) {
    super(
      `Some project folders could not be read: ${issues
        .slice(0, 3)
        .map((issue) => `${issue.path || '.'} (${issue.code})`)
        .join(', ')}${issues.length > 3 ? ` (+${issues.length - 3})` : ''}`,
    );
    this.name = 'IncompleteScanError';
  }
}

async function refreshScanProjection(
  scope: ProjectScope,
  options: { force?: boolean; reason?: ScanReason } = {},
): Promise<ScanOutcome> {
  if (!sameProjectScope(scope, projectScopeState.get())) return 'stale';
  const isCurrent = scanRequests.begin(scope);
  const retry = async (): Promise<void> => {
    await requestScan(scope, { force: true, reason: 'manual' });
  };
  try {
    const next = await withScanTimeout(window.api.invoke<
      { expectedScope: ProjectScope; force?: boolean; reason?: ScanReason },
      IrisScanResult
    >(CHANNELS.PROJECT_SCAN, {
      expectedScope: scope,
      ...(options.force ? { force: true } : {}),
      ...(options.reason ? { reason: options.reason } : {}),
    }));
    if (!isCurrent()) return 'stale';
    // An incomplete scan lists unreadable folders as empty: keep what the
    // last projection showed there instead of "deleting" those documents.
    const previous = state.scan && sameProjectScope(scope, state.scope) ? state.scan : null;
    const scan = mergeIncompleteScan(previous, next);
    reconcileLensPrefs(scope.root, scan.workspaces);
    setState({ scan });
    if (isIncompleteScan(next)) {
      healthStore.degrade({
        key: 'project-projection', domain: 'project-projection', scope, retry,
        cause: new IncompleteScanError(next.completeness?.issues ?? []),
      });
      return 'incomplete';
    }
    healthStore.resolve('project-projection', scope);
    return 'complete';
  } catch (cause) {
    if (!isCurrent()) return 'stale';
    healthStore.degrade({ key: 'project-projection', domain: 'project-projection', cause, scope, retry });
    return 'failed';
  }
}

function clearRetry(lane: ScanLane): void {
  if (lane.retryTimer) clearTimeout(lane.retryTimer);
  lane.retryTimer = null;
}

function laneFor(scope: ProjectScope): ScanLane {
  if (scanLane && sameProjectScope(scanLane.scope, scope)) return scanLane;
  if (scanLane) clearRetry(scanLane);
  scanLane = {
    scope,
    inFlight: null,
    dirty: false,
    force: false,
    reason: 'command',
    retryAttempt: 0,
    retryTimer: null,
  };
  return scanLane;
}

function isLaneCurrent(lane: ScanLane): boolean {
  return scanLane === lane && sameProjectScope(lane.scope, projectScopeState.get());
}

function scheduleRetry(lane: ScanLane): void {
  if (lane.retryTimer) return;
  const delay = SCAN_RETRY_DELAYS_MS[lane.retryAttempt];
  if (delay === undefined) return; // exhausted: stays degraded until the next trigger or a manual retry
  lane.retryAttempt += 1;
  lane.retryTimer = setTimeout(() => {
    lane.retryTimer = null;
    if (!isLaneCurrent(lane)) return;
    void requestScan(lane.scope, { reason: 'retry' });
  }, delay);
}

/**
 * Scan `scope` now, or join the running scan and make it go around once
 * more. Resolves when no request made before the call is still pending.
 */
function requestScan(
  scope: ProjectScope,
  options: { force?: boolean; reason?: ScanReason } = {},
): Promise<void> {
  if (!sameProjectScope(scope, projectScopeState.get())) return Promise.resolve();
  const lane = laneFor(scope);
  if (options.force) lane.force = true;
  lane.reason = options.reason ?? 'command';
  if (lane.inFlight) {
    lane.dirty = true;
    return lane.inFlight;
  }
  const run = async (): Promise<void> => {
    try {
      do {
        lane.dirty = false;
        const force = lane.force;
        const reason = lane.reason;
        lane.force = false;
        const outcome = await refreshScanProjection(scope, { force, reason });
        if (!isLaneCurrent(lane)) return;
        if (outcome === 'complete') {
          lane.retryAttempt = 0;
          clearRetry(lane);
        } else if (outcome === 'incomplete' || outcome === 'failed') {
          scheduleRetry(lane);
        }
        if (leftPanePrefs.getMode(scope.root) === 'files') await refreshRawProjection(scope);
        if (!isLaneCurrent(lane)) return;
      } while (lane.dirty);
    } finally {
      lane.inFlight = null;
    }
  };
  // async-boundary: handled — `run` never rejects: every scan failure is
  // caught by refreshScanProjection/refreshRawProjection and recorded as
  // projection health; callers await the stored promise.
  lane.inFlight = run();
  return lane.inFlight;
}

function eventScope(event: FsIrisChangedEvent): ProjectScope | null {
  return typeof event.projectGeneration === 'number'
    ? { root: event.projectRoot, generation: event.projectGeneration }
    : null;
}

async function refreshRawProjection(scope: ProjectScope): Promise<boolean> {
  if (!sameProjectScope(scope, projectScopeState.get())) return false;
  const isCurrent = rawRequests.begin(scope);
  try {
    const rawTree = await window.api.invoke<
      { expectedScope: ProjectScope },
      RawTreeNode | null
    >(CHANNELS.PROJECT_RAW_TREE, { expectedScope: scope });
    if (!isCurrent()) return false;
    reconcileDirectoryPrefs(scope.root, rawTree);
    setState({ rawTree });
    healthStore.resolve('project-raw-tree', scope);
    return true;
  } catch (cause) {
    if (isCurrent()) healthStore.degrade({
      key: 'project-raw-tree', domain: 'project-projection', cause, scope,
      retry: async () => { await refreshRawProjection(scope); },
    });
    return false;
  }
}

/** A view change may discard the only mounted draft, so it waits for the
 * unified save decision. Conflict-policy "ask" and write failures keep the
 * current view in place. */
async function canLeaveEditor(): Promise<boolean> {
  return editorStore.flushBeforeSwitch('view-switch');
}

function beginNavigationIntent(): number {
  navigationIntent += 1;
  documentNavigationStore.clear();
  return navigationIntent;
}

function isCurrentIntent(intent: number): boolean {
  return intent === navigationIntent;
}

async function mayCommitNavigation(intent: number): Promise<boolean> {
  return (await canLeaveEditor()) && isCurrentIntent(intent);
}

function currentAnchorKey(): string | null {
  if (state.view.kind === 'doc') return state.view.path;
  if (state.view.kind === 'root') return workspaceAnchorKey(DEFAULT_WORKSPACE_PATH);
  if (state.view.kind === 'workspace') return workspaceAnchorKey(state.view.path);
  return null;
}

function sessionStillMatches(sessionId: string, anchorKey: string): TerminalSessionInfo | null {
  const scope = state.scope;
  const session = sessionStore.get().sessions.find((candidate) => candidate.id === sessionId);
  if (
    !scope ||
    !session ||
    session.projectRoot !== scope.root ||
    session.projectGeneration !== scope.generation ||
    sessionAnchorKey(session) !== anchorKey
  ) {
    return null;
  }
  return session;
}

function selectPreparedSession(sessionId: string | undefined, anchorKey: string): boolean {
  if (!sessionId) return true;
  const session = sessionStillMatches(sessionId, anchorKey);
  if (!session || !state.scope) return false;
  sessionViewStore.select(state.scope, anchorKey, terminalSessionKey(sessionId));
  return true;
}

async function navigateToHub(
  intent: number,
  workspacePath: string,
  sessionId?: string,
): Promise<boolean> {
  const anchorKey = workspaceAnchorKey(workspacePath);
  if (currentAnchorKey() === anchorKey) {
    return isCurrentIntent(intent) && selectPreparedSession(sessionId, anchorKey);
  }
  if (!(await mayCommitNavigation(intent))) return false;
  if (!selectPreparedSession(sessionId, anchorKey)) return false;

  editorStore.closeSession();
  setState({
    docLoading: false,
    docError: null,
    view: hubView(workspacePath),
  });
  return true;
}

/**
 * The document read currently in flight, if any. Its `intent` is mutable: a
 * repeated navigation to the same, still-loading target adopts the read
 * instead of superseding it. Superseding it would discard the only read
 * while the new navigation — seeing the target already selected — starts
 * none, leaving the view loading forever.
 */
interface DocLoad {
  kind: 'doc' | 'collection';
  path: string;
  scope: ProjectScope;
  intent: number;
  promise: Promise<boolean>;
}

let activeDocLoad: DocLoad | null = null;

/** Hand the in-flight read of `path` to `intent`; null when there is none. */
function adoptDocLoad(kind: DocLoad['kind'], path: string, intent: number): Promise<boolean> | null {
  const load = activeDocLoad;
  if (
    !load ||
    load.kind !== kind ||
    load.path !== path ||
    !state.docLoading ||
    !sameProjectScope(load.scope, state.scope)
  ) {
    return null;
  }
  load.intent = intent;
  return load.promise;
}

async function runDocLoad(load: DocLoad, targeted: () => boolean): Promise<boolean> {
  activeDocLoad = load;
  const stillWanted = (): boolean =>
    isCurrentIntent(load.intent) && targeted() && sameProjectScope(load.scope, state.scope);
  try {
    const content = await window.api.invoke<
      { path: string; expectedScope: ProjectScope },
      DocContent
    >(CHANNELS.DOC_READ, { path: load.path, expectedScope: load.scope });
    if (!stillWanted()) return false;
    editorStore.openSession(content);
    setState({ docLoading: false });
    return true;
  } catch (err) {
    if (stillWanted()) {
      editorStore.closeSession();
      setState({
        docLoading: false,
        docError: err instanceof Error ? err.message : String(err),
      });
    }
    return false;
  } finally {
    if (activeDocLoad === load) activeDocLoad = null;
  }
}

function startDocLoad(
  kind: DocLoad['kind'],
  intent: number,
  path: string,
  targeted: () => boolean,
): Promise<boolean> {
  const scope = state.scope;
  if (!scope) return Promise.resolve(false);
  const load: DocLoad = { kind, path, scope, intent, promise: Promise.resolve(false) };
  // async-boundary: handled — runDocLoad never rejects (read failures become
  // docError); the promise is returned to the caller and to adopters.
  load.promise = runDocLoad(load, targeted);
  return load.promise;
}

async function commitDocNavigation(
  intent: number,
  path: string,
  sessionId?: string,
): Promise<boolean> {
  if (!selectPreparedSession(sessionId, path)) return false;

  const scope = state.scope;
  if (!scope) return false;
  revealDocumentInLeftPane(path);
  setState({ docLoading: true, docError: null, view: { kind: 'doc', path } });
  return startDocLoad('doc', intent, path, () => state.view.kind === 'doc' && state.view.path === path);
}

async function navigateToDoc(
  intent: number,
  path: string,
  sessionId?: string,
): Promise<boolean> {
  if (state.view.kind === 'doc' && state.view.path === path && state.docError === null) {
    if (!state.docLoading) {
      const selected = isCurrentIntent(intent) && selectPreparedSession(sessionId, path);
      if (selected) revealDocumentInLeftPane(path);
      return selected;
    }
    const adopted = adoptDocLoad('doc', path, intent);
    if (adopted) {
      if (!selectPreparedSession(sessionId, path)) return false;
      revealDocumentInLeftPane(path);
      return adopted;
    }
    // Loading with no read to adopt: start a fresh one below.
  }
  if (!(await mayCommitNavigation(intent))) return false;
  return commitDocNavigation(intent, path, sessionId);
}

function revealDocumentInLeftPane(path: string): void {
  const scope = state.scope;
  if (!scope || !state.scan) return;
  const doc = findDocByPath(state.scan.workspaces, path);
  if (doc) leftPanePrefs.revealDocument(scope.root, doc.workspacePath, doc.type, doc.sectionPath);
}

function loadCollectionDoc(intent: number, path: string): Promise<boolean> {
  return startDocLoad(
    'collection',
    intent,
    path,
    () => state.view.kind === 'collection' && state.view.selectedPath === path,
  );
}

async function navigateToCollectionDoc(intent: number, path: string): Promise<boolean> {
  if (
    state.view.kind === 'collection' &&
    state.view.selectedPath === path &&
    state.docError === null
  ) {
    if (!state.docLoading) return isCurrentIntent(intent);
    const adopted = adoptDocLoad('collection', path, intent);
    if (adopted) return adopted;
    // Loading with no read to adopt: start a fresh one below.
  }
  if (!(await mayCommitNavigation(intent))) return false;
  if (state.view.kind !== 'collection') return false;
  const doc = findDocByPath(currentWorkspaces(), path);
  if (!doc || doc.type !== state.view.type || doc.workspacePath !== state.view.workspacePath) {
    return false;
  }

  collectionSelectionByScope.set(
    collectionScopeKey(state.view.type, state.view.workspacePath),
    path,
  );
  editorStore.closeSession();
  setState({
    docLoading: true,
    docError: null,
    view: { ...state.view, selectedPath: path },
  });
  return loadCollectionDoc(intent, path);
}

export const projectStore = {
  get(): ProjectState {
    return state;
  },

  markOpening(): void {
    beginNavigationIntent();
    projectScopeState.setSwitching(true);
    setState({ phase: 'opening', error: null });
  },

  /** Commit hook of project.open. */
  handleOpened(result: Omit<ProjectOpenResult, 'projectSettings'>): void {
    this.commitOpened(result);
    // Changes that landed while the project was opening were not part of
    // `scan`; their events could not be applied yet. Replay them now.
    const pending = pendingOpenRefresh;
    pendingOpenRefresh = null;
    if (pending && sameProjectScope(pending, result.scope)) {
      void requestScan(result.scope, { reason: 'fs-event' });
    }
  },

  commitOpened(result: Omit<ProjectOpenResult, 'projectSettings'>): void {
    const { scan, scope } = result;
    reconcileLensPrefs(scope.root, scan.workspaces);
    const idempotent = sameProjectScope(scope, state.scope);
    healthStore.resetForScope(scope);
    if (idempotent) {
      projectScopeState.set(scope);
      projectScopeState.setSwitching(false);
      setState({ phase: 'ready', error: null, scope, scan });
      return;
    }
    beginNavigationIntent();
    collectionSelectionByScope.clear();
    todosReturnTarget = null;
    sessionViewStore.clear();
    editorStore.closeSession();
    projectScopeState.set(scope);
    projectScopeState.setSwitching(false);
    setState({
      phase: 'ready',
      error: null,
      scope,
      scan,
      rawTree: null,
      // An opened folder starts at its hub; no document means no editor pane.
      view: { kind: 'root' },
      docLoading: false,
      docError: null,
    });
    if (leftPanePrefs.getMode(scope.root) === 'files') void this.refreshRawTree();
  },

  handleOpenFailed(message: string): void {
    projectScopeState.setSwitching(false);
    setState({ phase: state.scan ? 'ready' : 'error', error: message });
    // The switch rolled back: events the current project received meanwhile
    // were parked as pending; apply them now.
    const pending = pendingOpenRefresh;
    pendingOpenRefresh = null;
    const scope = state.scope;
    if (state.phase === 'ready' && scope && pending && sameProjectScope(pending, scope)) {
      void requestScan(scope, { reason: 'fs-event' });
    }
  },

  /** Renderer reload: main already owns the project, so hydrate by query
   *  instead of replaying the external project.open verb. */
  async restoreActive(scope: ProjectScope): Promise<void> {
    projectScopeState.set(scope);
    setState({ phase: 'opening', error: null, scope });
    try {
      const scan = await window.api.invoke<
        { expectedScope: ProjectScope },
        IrisScanResult
      >(CHANNELS.PROJECT_SCAN, { expectedScope: scope });
      if (!sameProjectScope(scope, projectScopeState.get())) return;
      this.handleOpened({ scope, scan, sessions: [] });
    } catch (err) {
      if (!sameProjectScope(scope, projectScopeState.get())) return;
      this.handleOpenFailed(err instanceof Error ? err.message : String(err));
    }
  },

  /**
   * A file-system event whose scope is not the committed one (the ISR drops
   * it). If it belongs to a project still opening, remember it: the open
   * commit replays it when the scopes match.
   */
  noteUncommittedFsEvent(event: FsIrisChangedEvent): void {
    const scope = eventScope(event);
    if (scope) pendingOpenRefresh = scope;
  },

  /** ISR entry: a batch of .iris/ changes landed — re-project. */
  async refreshFromFs(event: FsIrisChangedEvent): Promise<void> {
    const scope = state.scope;
    const target = eventScope(event);
    if (state.phase !== 'ready') {
      // Opening/restoring: the scan in flight may already have listed the
      // changed folder. Remember the event instead of dropping it.
      if (target) pendingOpenRefresh = target;
      return;
    }
    if (!scope || !target || !sameProjectScope(scope, target)) return;
    const reason: ScanReason = event.resync ? 'resync' : 'fs-event';

    // Capture the pre-rescan view and linked sessions. The main process may
    // deliver the session re-anchor event immediately before this filesystem
    // event, so the current projection alone is not a reliable source of the
    // deleted document's original workspace.
    const viewBeforeRefresh = state.view;
    const selectedPathBeforeRefresh = selectedPathForView(viewBeforeRefresh);
    const selectedSessionKeyBeforeRefresh =
      scope && selectedPathBeforeRefresh
        ? sessionViewStore.selected(scope, selectedPathBeforeRefresh)
        : null;
    const deletedLinkedSessions = sessionStore
      .get()
      .sessions.filter(
        (session) =>
          session.docPath !== null && changeRemovesPath(session.docPath, event.changes),
      )
      .map((session) => ({
        id: session.id,
        workspacePath: session.workspacePath,
        docPath: session.docPath,
      }));
    await requestScan(scope, { reason });
    if (!sameProjectScope(scope, projectScopeState.get())) return;

    // Editor-side reaction to changes of the open doc (echo dedup, live
    // reload, conflict flag, unlink) is handled by editorStore via the ISR
    // in cpu/interrupts.ts — not here. But if the selected doc vanished,
    // clear the selection.
    for (const [key, path] of collectionSelectionByScope) {
      if (changeRemovesPath(path, event.changes)) collectionSelectionByScope.delete(key);
    }

    const selectedPath = selectedPathForView(state.view);
    const selectedWasDeleted =
      selectedPathBeforeRefresh !== null &&
      changeRemovesPath(selectedPathBeforeRefresh, event.changes) &&
      selectedPath === selectedPathBeforeRefresh;
    if (selectedWasDeleted) {
      const selectedDeletedSessions = deletedLinkedSessions.filter(
        (candidate) => candidate.docPath === selectedPathBeforeRefresh,
      );
      const selectedReanchoredSessionId = terminalSessionId(selectedSessionKeyBeforeRefresh);
      const selectedReanchoredSessions = selectedReanchoredSessionId
        ? sessionStore
            .get()
            .sessions.filter(
              (session) =>
                session.id === selectedReanchoredSessionId && session.docPath === null,
            )
        : [];
      const orphanedSessions = sessionStore.get().sessions.filter(
        (session) =>
          selectedDeletedSessions.some((candidate) => candidate.id === session.id) ||
          session.orphanedDocPath === selectedPathBeforeRefresh ||
          selectedReanchoredSessions.some((candidate) => candidate.id === session.id),
      );
      if (orphanedSessions.length > 0 || selectedDeletedSessions.length > 0) {
        const fallback = fallbackWorkspacePath(
          orphanedSessions.length > 0
            ? orphanedSessions
            : selectedDeletedSessions.map((candidate) => ({
                workspacePath: candidate.workspacePath,
              })),
          state.scan,
        );
        const fallbackAnchor = workspaceAnchorKey(fallback);
        beginNavigationIntent();
        editorStore.closeSession();
        if (
          selectedSessionKeyBeforeRefresh &&
          (orphanedSessions.some(
            (session) => selectedSessionKeyBeforeRefresh === terminalSessionKey(session.id),
          ) ||
            selectedDeletedSessions.some(
              (session) => selectedSessionKeyBeforeRefresh === terminalSessionKey(session.id),
            )) &&
          scope
        ) {
          sessionViewStore.select(scope, fallbackAnchor, selectedSessionKeyBeforeRefresh);
        }
        setState({
          view: hubView(fallback),
          docLoading: false,
          docError: null,
        });
        return;
      }

      beginNavigationIntent();
      editorStore.closeSession();
      if (state.view.kind === 'collection') {
        collectionSelectionByScope.delete(
          collectionScopeKey(state.view.type, state.view.workspacePath),
        );
        setState({
          view: { ...state.view, selectedPath: null },
          docLoading: false,
          docError: null,
        });
      } else {
        setState({ view: { kind: 'doc', path: null }, docLoading: false, docError: null });
      }
    }
  },

  /** Open a type-level collection view (issue panel etc.). */
  async openCollection(type: DocType, workspacePath: string): Promise<boolean> {
    if (
      state.view.kind === 'collection' &&
      state.view.type === type &&
      state.view.workspacePath === workspacePath
    ) {
      return true;
    }
    const intent = beginNavigationIntent();
    if (!(await mayCommitNavigation(intent))) return false;

    const returnTo = state.view.kind === 'collection' ? state.view.returnTo : state.view;
    const returnWorkspacePath =
      state.view.kind === 'collection'
        ? state.view.returnWorkspacePath
        : state.view.kind === 'doc' && state.view.path
          ? findDocByPath(currentWorkspaces(), state.view.path)?.workspacePath ?? null
          : null;
    const returnEntry =
      state.view.kind === 'collection'
        ? state.view.returnEntry
        : { type, workspacePath };
    const rememberedPath =
      collectionSelectionByScope.get(collectionScopeKey(type, workspacePath)) ?? null;
    const rememberedDoc = rememberedPath ? findDocByPath(currentWorkspaces(), rememberedPath) : null;
    const selectedPath =
      rememberedDoc?.type === type && rememberedDoc.workspacePath === workspacePath
        ? rememberedPath
        : null;
    if (rememberedPath && !selectedPath) {
      collectionSelectionByScope.delete(collectionScopeKey(type, workspacePath));
    }
    const reuseSession = selectedPath !== null && editorStore.get()?.path === selectedPath;
    if (reuseSession) editorStore.prepareForRemount();
    else editorStore.closeSession();
    setState({
      view: {
        kind: 'collection',
        type,
        workspacePath,
        selectedPath,
        returnTo,
        returnWorkspacePath,
        returnEntry,
      },
      docLoading: selectedPath !== null && !reuseSession,
      docError: null,
    });
    if (selectedPath !== null && !reuseSession) {
      return loadCollectionDoc(intent, selectedPath);
    }
    return true;
  },

  /** Select a document for the collection's right-hand detail pane. */
  async selectCollectionDoc(path: string): Promise<boolean> {
    return navigateToCollectionDoc(beginNavigationIntent(), path);
  },

  /** Move a collection document into the normal editor + terminal shell. */
  async openCollectionDocInDefaultView(path?: string): Promise<boolean> {
    if (state.view.kind !== 'collection') return false;
    const targetPath = path ?? state.view.selectedPath;
    if (!targetPath) return false;
    if (
      state.view.selectedPath !== targetPath ||
      editorStore.get()?.path !== targetPath
    ) {
      if (!(await navigateToCollectionDoc(beginNavigationIntent(), targetPath))) return false;
    }
    if (
      state.view.kind !== 'collection' ||
      !state.view.selectedPath ||
      editorStore.get()?.path !== state.view.selectedPath
    ) {
      return false;
    }
    beginNavigationIntent();
    const selectedPath = state.view.selectedPath;
    editorStore.prepareForRemount();
    revealDocumentInLeftPane(selectedPath);
    setState({ view: { kind: 'doc', path: selectedPath }, docLoading: false, docError: null });
    return true;
  },

  /** Leave a document collection and restore the exact main-page view that opened it. */
  async leaveCollection(): Promise<boolean> {
    if (state.view.kind !== 'collection') return false;
    const intent = beginNavigationIntent();
    if (!(await mayCommitNavigation(intent))) return false;
    if (state.view.kind !== 'collection') return false;

    const { returnTo, returnWorkspacePath } = state.view;
    if (returnTo.kind === 'doc' && returnTo.path) {
      const sourceStillExists = state.scan
        ? findDocByPath(state.scan.workspaces, returnTo.path) !== null
        : true;
      if (sourceStillExists) return commitDocNavigation(intent, returnTo.path);
    }

    editorStore.closeSession();
    if (returnTo.kind === 'doc') {
      const fallback = returnWorkspacePath ?? DEFAULT_WORKSPACE_PATH;
      const fallbackExists = state.scan
        ? workspaceExists(state.scan.workspaces, fallback)
        : fallback === DEFAULT_WORKSPACE_PATH;
      setState({
        view: fallbackExists ? hubView(fallback) : { kind: 'root' },
        docLoading: false,
        docError: null,
      });
      return true;
    }
    if (
      returnTo.kind === 'workspace' &&
      state.scan &&
      !workspaceExists(state.scan.workspaces, returnTo.path)
    ) {
      setState({ view: { kind: 'root' }, docLoading: false, docError: null });
      return true;
    }
    if (
      returnTo.kind === 'todos' &&
      state.scan &&
      !workspaceExists(state.scan.workspaces, returnTo.workspacePath)
    ) {
      setState({ view: { kind: 'root' }, docLoading: false, docError: null });
      return true;
    }
    setState({ view: returnTo, docLoading: false, docError: null });
    return true;
  },

  /** Open one workspace's todo panel (unchecked tasks across its active issues). */
  async openTodos(workspacePath: string): Promise<boolean> {
    const intent = beginNavigationIntent();
    if (!(await mayCommitNavigation(intent))) return false;
    if (state.view.kind !== 'todos') {
      todosReturnTarget = {
        view: state.view,
        workspacePath:
          state.view.kind === 'doc' && state.view.path
            ? findDocByPath(currentWorkspaces(), state.view.path)?.workspacePath ?? null
            : null,
      };
    }
    editorStore.closeSession();
    setState({ view: { kind: 'todos', workspacePath }, docLoading: false, docError: null });
    return true;
  },

  /** Toggle the toolbar's todo panel, restoring its source view on the second click. */
  async toggleTodos(): Promise<boolean> {
    if (state.view.kind !== 'todos') return this.openTodos(workspaceOfView(state.view));
    const intent = beginNavigationIntent();
    if (!(await mayCommitNavigation(intent))) return false;

    let view: MiddleView = todosReturnTarget?.view ?? { kind: 'root' };
    const workspaces = state.scan?.workspaces ?? null;
    if (view.kind === 'doc' && view.path) {
      // Unindexed files from the raw tree are read normally; indexed documents
      // that disappeared fall back to their original workspace.
      if (!todosReturnTarget?.workspacePath || !workspaces || findDocByPath(workspaces, view.path)) {
        return commitDocNavigation(intent, view.path);
      }
      view = hubView(todosReturnTarget.workspacePath);
    }
    if (
      view.kind === 'workspace' &&
      (view.path === DEFAULT_WORKSPACE_PATH || (workspaces && !workspaceExists(workspaces, view.path)))
    ) {
      view = { kind: 'root' };
    }
    if (view.kind === 'collection') {
      if (workspaces && !workspaceExists(workspaces, view.workspacePath)) {
        view = { kind: 'root' };
      } else {
        const selectedDoc =
          view.selectedPath && workspaces ? findDocByPath(workspaces, view.selectedPath) : null;
        if (
          !selectedDoc || selectedDoc.type !== view.type ||
          selectedDoc.workspacePath !== view.workspacePath
        ) {
          view = { ...view, selectedPath: null };
        }
      }
    }

    editorStore.closeSession();
    const selectedPath = selectedPathForView(view);
    setState({ view, docLoading: selectedPath !== null, docError: null });
    if (view.kind === 'collection' && selectedPath) {
      return loadCollectionDoc(intent, selectedPath);
    }
    return true;
  },

  /** The special root node (E-4): project-root sessions fill the area beside
   *  the tree, with no document editor. */
  async selectRoot(): Promise<boolean> {
    return navigateToHub(beginNavigationIntent(), DEFAULT_WORKSPACE_PATH);
  },

  /** A sub-workspace hub (terminal parity with the root node): like
   *  selectRoot, the middle pane yields to a full-width terminal and the
   *  right pane stages this workspace's hub sessions. */
  async selectWorkspace(path: string): Promise<boolean> {
    return navigateToHub(beginNavigationIntent(), path);
  },

  /** One user intent: navigate to a session's anchor and select it there. */
  async activateSession(sessionId: string): Promise<boolean> {
    const session = sessionStore.get().sessions.find((candidate) => candidate.id === sessionId);
    const scope = state.scope;
    if (
      !session ||
      !scope ||
      session.projectRoot !== scope.root ||
      session.projectGeneration !== scope.generation
    ) {
      return false;
    }

    const intent = beginNavigationIntent();
    if (session.docPath !== null) {
      return navigateToDoc(intent, session.docPath, sessionId);
    }
    return navigateToHub(intent, session.workspacePath ?? DEFAULT_WORKSPACE_PATH, sessionId);
  },

  /**
   * Show a document in its target section before doc.move resolves, so a
   * drop lands at once instead of after the move and a rescan. Scans that
   * started before the patch are superseded so they cannot paint the old
   * position back; the caller rescans afterwards either way (followMovedDocs
   * on success, `rescan()` to roll back on failure).
   */
  previewDocMove(path: string, sectionPath: string): boolean {
    const scope = state.scope;
    const scan = state.scan;
    const parsed = parseDocPath(path);
    if (!scope || !scan || !parsed || parsed.sectionPath === sectionPath) return false;
    const nextPath = docPath(parsed.workspacePath, parsed.type, sectionPath, parsed.fileName);
    let found = false;
    const workspaces = scan.workspaces.map((ws) => {
      if (ws.path !== parsed.workspacePath) return ws;
      const docs = ws.docs.map((doc) => {
        if (doc.path !== path) return doc;
        found = true;
        return { ...doc, path: nextPath, sectionPath };
      });
      docs.sort((a, b) => a.path.localeCompare(b.path));
      return { ...ws, docs };
    });
    if (!found) return false;
    scanRequests.begin(scope);
    setState({ scan: { ...scan, workspaces } });
    return true;
  },

  /**
   * Show a new subsection order at once, before section.reorder resolves.
   * Mirrors what the scanner will report: listed names get their index,
   * every other sibling becomes unlisted.
   */
  previewSectionOrder(target: {
    workspacePath: string;
    type: DocType;
    parentPath: string;
    names: readonly string[];
  }): boolean {
    const scope = state.scope;
    const scan = state.scan;
    if (!scope || !scan) return false;
    const ranks = new Map(target.names.map((name, index) => [name, index]));
    let changed = false;
    const workspaces = scan.workspaces.map((ws) => {
      if (ws.path !== target.workspacePath) return ws;
      const sections = ws.sections.map((section) => {
        if (section.type !== target.type || parentSectionPath(section.path) !== target.parentPath) return section;
        const rank = ranks.get(sectionLeafName(section.path)) ?? null;
        if (rank === section.rank) return section;
        changed = true;
        return { ...section, rank };
      });
      return changed ? { ...ws, sections } : ws;
    });
    if (!changed) return false;
    scanRequests.begin(scope);
    setState({ scan: { ...scan, workspaces } });
    return true;
  },

  /**
   * Follow documents Iris itself moved (doc.move / section.rename): the
   * open document, the collection selection and remembered selections move
   * to the new paths instead of reading as deleted. Call right after the
   * move resolves — before the watcher's unlink batch lands.
   */
  async followMovedDocs(moves: readonly DocMove[]): Promise<void> {
    if (moves.length === 0) return;
    const byFrom = new Map(moves.map((move) => [move.from, move.to]));
    for (const [key, path] of collectionSelectionByScope) {
      const next = byFrom.get(path);
      if (next) collectionSelectionByScope.set(key, next);
    }
    await this.rescan();
    const view = state.view;
    if (view.kind === 'doc' && view.path) {
      const next = byFrom.get(view.path);
      if (next) {
        // The draft was flushed before the move; reopen at the new path.
        editorStore.closeSession();
        await commitDocNavigation(beginNavigationIntent(), next);
      }
    } else if (view.kind === 'collection' && view.selectedPath) {
      const next = byFrom.get(view.selectedPath);
      if (next) {
        const intent = beginNavigationIntent();
        editorStore.closeSession();
        setState({ view: { ...view, selectedPath: next }, docLoading: true, docError: null });
        await loadCollectionDoc(intent, next);
      }
    }
  },

  /** Explicit re-projection (used by init/workspace commits). */
  async rescan(options: { force?: boolean; reason?: ScanReason } = {}): Promise<void> {
    if (state.phase !== 'ready') return;
    const scope = state.scope;
    if (!scope) return;
    await requestScan(scope, { reason: options.reason ?? 'command', ...(options.force ? { force: true } : {}) });
  },

  /** Select a document without altering that document's remembered terminal. */
  async selectDoc(path: string): Promise<boolean> {
    return navigateToDoc(beginNavigationIntent(), path);
  },

  /** Navigate to a document target without changing ordinary selection semantics. */
  async navigateDoc(target: { path: string; fragment: string }): Promise<boolean> {
    const intent = beginNavigationIntent();
    const navigated = await navigateToDoc(intent, target.path);
    if (!navigated || !isCurrentIntent(intent)) return false;
    const session = editorStore.get();
    if (!session || session.path !== target.path) return false;
    documentNavigationStore.request(target.path, session.generation, target.fragment);
    return true;
  },

  async setLeftPaneMode(mode: LeftPaneMode): Promise<void> {
    const scope = state.scope;
    if (!scope) return;
    leftPanePrefs.setMode(scope.root, mode);
    if (mode === 'files' && state.phase === 'ready') {
      await this.refreshRawTree();
    }
  },

  async refreshRawTree(): Promise<void> {
    const scope = state.scope;
    if (!scope) return;
    await refreshRawProjection(scope);
  },
};

export function useProject(): ProjectState {
  return useSyncExternalStore(
    (onStoreChange) => {
      subscribers.add(onStoreChange);
      return () => {
        subscribers.delete(onStoreChange);
      };
    },
    () => state,
  );
}
