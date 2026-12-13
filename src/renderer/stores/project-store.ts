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
import { isIncompleteScan, mergeIncompleteScan, scanDocPaths } from '@shared/scan-merge';
import {
  applyOverlays,
  duplicateDocPaths,
  movedDocPath,
  moveTargetTaken,
  overlayState,
  type ScanOverlay,
} from '@shared/scan-overlay';
import { CHANNELS } from '@shared/protocol';
import { docFormatOf } from '@shared/html-doc';
import { editorStore, readDocFromDisk } from './editor-store';
import { fsEventAffectsPath } from '@renderer/lib/fs-change';
import { sessionAnchorKey, sessionStore, workspaceAnchorKey } from './session-store';
import { projectScopeState, sameProjectScope } from './project-scope-state';
import { sessionViewStore } from './session-view-store';
import { terminalSessionKey } from '@renderer/lib/session-projection';
import { healthStore } from './health-store';
import { createProjectRequestTracker } from '@renderer/lib/project-request';
import { forgetReadingPositions, moveReadingPositions } from '@renderer/lib/scroll-memory';
import { findDocByPath, workspaceExists } from '@renderer/lib/doc-utils';
import {
  DEFAULT_WORKSPACE_PATH,
  parseDocPath,
  workspaceOf,
} from '@shared/layout';
import { documentNavigationStore } from './document-navigation-store';
import { lensPrefs } from './lens-prefs';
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

export type RawTreeStatus = 'idle' | 'loading' | 'loaded' | 'failed';

export interface ProjectState {
  phase: ProjectPhase;
  /** Human-readable open failure (lastRoot vanished, not a directory…). */
  error: string | null;
  scope: ProjectScope | null;
  scan: IrisScanResult | null;
  rawTree: RawTreeNode | null;
  /** Lifecycle of the latest raw-tree request; a failure keeps the old tree. */
  rawTreeStatus: RawTreeStatus;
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
  rawTreeStatus: 'idle',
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
  constructor(what = 'Project scan') {
    super(`${what} did not answer within ${SCAN_TIMEOUT_MS / 1000} s`);
    this.name = 'ScanTimeoutError';
  }
}

/** Bound every projection query (scan, raw tree, restore): none may wedge a lane. */
function withScanTimeout<T>(request: Promise<T>, what?: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScanTimeoutError(what)), SCAN_TIMEOUT_MS);
  });
  // The losing request may still settle later; never leave it unhandled.
  request.catch(() => undefined);
  return Promise.race([request, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

let scanLane: ScanLane | null = null;

/**
 * File-system events for scopes that are not (yet) committed in this
 * renderer — they arrived while a project was opening/restoring. Kept per
 * scope: an event of the project being opened must not be overwritten by one
 * of the project being left (follow-up finding 4). A commit replays only its
 * own scope's entry as one rescan and drops the rest.
 */
const pendingOpenRefresh = new Set<string>();

function scopeKey(scope: ProjectScope): string {
  return `${scope.root}\u0000${scope.generation}`;
}

/** Take (and clear) the parked refresh of `scope`; other scopes' entries are dropped. */
function takePendingOpenRefresh(scope: ProjectScope | null): boolean {
  const pending = scope !== null && pendingOpenRefresh.has(scopeKey(scope));
  pendingOpenRefresh.clear();
  return pending;
}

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

/*
 * ── Projection = trusted base snapshot ⊕ pending operations ─────────────
 *
 * `state.scan` is derived, never written directly. The base is the last disk
 * snapshot committed through `commitScan` — the single entry point for every
 * source (open, restore, rescans) — and only a snapshot whose main-process
 * `snapshotSeq` is newer replaces it (follow-up finding 4). Operations still
 * in flight (a dragged document, a section reorder) are overlays applied on
 * top, so a scan landing mid-drag can no longer paint the old position back
 * and a preview can never produce a duplicate path (finding 7). The same
 * registry tells the fs-event handler which vanished paths are moves Iris is
 * performing rather than deletions (finding 6).
 */

let baseScan: IrisScanResult | null = null;
let baseScope: ProjectScope | null = null;
let committedSeq: number | null = null;

interface PendingOp {
  id: string;
  scope: ProjectScope;
  overlay: ScanOverlay | null;
  /** True for document paths this operation is moving away. */
  moves: (path: string) => boolean;
  /** The operation returned (successfully); the overlay waits for the base. */
  resolved: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/** An operation that never settles must not hold the projection forever. */
const PENDING_OP_TIMEOUT_MS = 15_000;

const pendingOps = new Map<string, PendingOp>();
let nextOpId = 0;

function dropOp(id: string): void {
  const op = pendingOps.get(id);
  if (!op) return;
  if (op.timer) clearTimeout(op.timer);
  pendingOps.delete(id);
}

function clearOps(): void {
  for (const id of [...pendingOps.keys()]) dropOp(id);
}

function liveOverlays(): ScanOverlay[] {
  const overlays: ScanOverlay[] = [];
  for (const op of pendingOps.values()) {
    if (op.overlay && sameProjectScope(op.scope, baseScope)) overlays.push(op.overlay);
  }
  return overlays;
}

function projection(): IrisScanResult | null {
  if (!baseScan) return null;
  const overlays = liveOverlays();
  const scan = overlays.length > 0 ? applyOverlays(baseScan, overlays) : baseScan;
  if (import.meta.env.DEV) {
    const duplicates = duplicateDocPaths(scan);
    if (duplicates.length > 0) console.error('[project-store] projection has duplicate paths', duplicates);
  }
  return scan;
}

/** Recompute the projection (plus any other state) and notify once. */
function publish(patch: Partial<ProjectState> = {}): void {
  setState({ ...patch, scan: projection() });
  applyRevealIntent();
}

/** A resolved operation leaves as soon as the base no longer needs it. */
function pruneOps(): void {
  if (!baseScan) return;
  for (const op of [...pendingOps.values()]) {
    if (!sameProjectScope(op.scope, baseScope)) {
      dropOp(op.id);
    } else if (op.resolved && (!op.overlay || overlayState(baseScan, op.overlay) !== 'pending')) {
      dropOp(op.id);
    }
  }
}

/**
 * The only way a disk snapshot enters the projection. Returns false when the
 * snapshot is older than the one already committed for this scope.
 */
function commitScan(scope: ProjectScope, next: IrisScanResult): boolean {
  const same = sameProjectScope(scope, baseScope);
  if (
    same &&
    committedSeq !== null &&
    typeof next.snapshotSeq === 'number' &&
    next.snapshotSeq <= committedSeq
  ) {
    return false;
  }
  if (!same) {
    clearOps();
    committedSeq = null;
  }
  // An incomplete scan lists unreadable folders as empty: keep what the
  // last trusted snapshot showed there instead of "deleting" those documents.
  const scan = mergeIncompleteScan(same ? baseScan : null, next);
  if (same && baseScan) {
    // Use disk snapshots, including recovered watcher scans. The overlay may
    // hide a source before its move succeeds, and an unlink may be an atomic save.
    const present = scanDocPaths(scan);
    for (const ws of baseScan.workspaces) {
      for (const doc of ws.docs) {
        if (!present.has(doc.path) && !isBeingMoved(scope, doc.path)) {
          retireDocumentView((path) => path === doc.path, true);
          forgetReadingPositions(scope.root, doc.path);
        }
      }
    }
  }
  baseScan = scan;
  baseScope = scope;
  if (typeof next.snapshotSeq === 'number') committedSeq = next.snapshotSeq;
  reconcileLensPrefs(scope.root, scan.workspaces);
  pruneOps();
  return true;
}

function registerOp(scope: ProjectScope, overlay: ScanOverlay | null, moves: (path: string) => boolean): string {
  const id = `op-${++nextOpId}`;
  const op: PendingOp = { id, scope, overlay, moves, resolved: false, timer: null };
  op.timer = setTimeout(() => {
    if (!pendingOps.has(id)) return;
    console.warn(`[project-store] operation ${id} did not settle within ${PENDING_OP_TIMEOUT_MS / 1000} s; dropping its preview`);
    dropOp(id);
    publish();
    if (sameProjectScope(scope, projectScopeState.get())) void requestScan(scope, { reason: 'command' });
  }, PENDING_OP_TIMEOUT_MS);
  pendingOps.set(id, op);
  return id;
}

/** True while an operation of `scope` is moving `path` away. */
function isBeingMoved(scope: ProjectScope, path: string): boolean {
  for (const op of pendingOps.values()) {
    if (sameProjectScope(op.scope, scope) && op.moves(path)) return true;
  }
  return false;
}

/*
 * ── Reveal intent (follow-up finding 8) ─────────────────────────────────
 * Selecting, creating or moving a document expands its ancestors in the left
 * pane. When the document is not in the projection yet (a create racing its
 * watcher event), the request waits for the snapshot that contains it.
 */
const REVEAL_INTENT_MS = 10_000;
let revealIntent: { scope: ProjectScope; path: string; deadline: number } | null = null;

function revealIfProjected(scope: ProjectScope, path: string): boolean {
  if (!state.scan || !sameProjectScope(scope, state.scope)) return false;
  const doc = findDocByPath(state.scan.workspaces, path);
  if (!doc) return false;
  leftPanePrefs.revealDocument(scope.root, doc.workspacePath, doc.type, doc.sectionPath);
  return true;
}

function applyRevealIntent(): void {
  const intent = revealIntent;
  if (!intent) return;
  if (!sameProjectScope(intent.scope, state.scope) || Date.now() > intent.deadline) {
    revealIntent = null;
    return;
  }
  if (revealIfProjected(intent.scope, intent.path)) revealIntent = null;
}

/**
 * After a snapshot lands, a view scoped to a workspace that no longer exists
 * (deleted externally, or the whole `.iris/` gone) falls back to the root
 * hub instead of showing a stale hub, an empty collection, or — once there
 * are no workspaces at all — the document placeholder (D4, D5). Workspaces
 * never nest, so root is the only surviving parent.
 */
function reconcileViewWithScan(): void {
  const scan = state.scan;
  if (state.phase !== 'ready' || !scan || scan.layoutError) return;
  const view = state.view;
  const workspacePath =
    view.kind === 'workspace'
      ? view.path
      : view.kind === 'collection' || view.kind === 'todos'
        ? view.workspacePath
        : null;
  if (workspacePath === null) return;
  // The default workspace's hub is root itself; its collections and todos
  // still need the workspace to be there.
  if (view.kind === 'workspace' && workspacePath === DEFAULT_WORKSPACE_PATH) return;
  if (workspaceExists(scan.workspaces, workspacePath)) return;
  const selectedPath = selectedPathForView(view);
  if (selectedPath && editorStore.hasUnsavedChanges(selectedPath)) return;

  if (view.kind === 'collection') {
    collectionSelectionByScope.delete(collectionScopeKey(view.type, view.workspacePath));
  }
  if (view.kind === 'todos') todosReturnTarget = null;
  beginNavigationIntent();
  editorStore.closeSession();
  setState({ view: { kind: 'root' }, docLoading: false, docError: null });
}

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
    // Older than what another entry point (an open, a restore) already
    // committed: that newer snapshot stands.
    if (!commitScan(scope, next)) return 'stale';
    publish();
    reconcileViewWithScan();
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
        // The raw tree has its own lane: a slow or hung directory listing must
        // not hold the document lane (follow-up finding 3).
        if (leftPanePrefs.getMode(scope.root) === 'files') void requestRawTree(scope);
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
  setState({ rawTreeStatus: 'loading' });
  try {
    const rawTree = await withScanTimeout(window.api.invoke<
      { expectedScope: ProjectScope },
      RawTreeNode | null
    >(CHANNELS.PROJECT_RAW_TREE, { expectedScope: scope }), 'Project file tree');
    if (!isCurrent()) return false;
    reconcileDirectoryPrefs(scope.root, rawTree);
    setState({ rawTree, rawTreeStatus: 'loaded' });
    healthStore.resolve('project-raw-tree', scope);
    return true;
  } catch (cause) {
    if (isCurrent()) {
      setState({ rawTreeStatus: 'failed' });
      healthStore.degrade({
        key: 'project-raw-tree', domain: 'project-projection', cause, scope,
        retry: async () => { await requestRawTree(scope); },
      });
    }
    return false;
  }
}

interface RawLane {
  scope: ProjectScope;
  inFlight: Promise<boolean> | null;
  dirty: boolean;
}

let rawLane: RawLane | null = null;

/** Same coalescing as `requestScan`, for the raw file tree only. */
function requestRawTree(scope: ProjectScope): Promise<boolean> {
  if (!sameProjectScope(scope, projectScopeState.get())) return Promise.resolve(false);
  if (!rawLane || !sameProjectScope(rawLane.scope, scope)) rawLane = { scope, inFlight: null, dirty: false };
  const lane = rawLane;
  if (lane.inFlight) {
    lane.dirty = true;
    return lane.inFlight;
  }
  const run = async (): Promise<boolean> => {
    let ok = false;
    try {
      do {
        lane.dirty = false;
        ok = await refreshRawProjection(scope);
      } while (lane.dirty && rawLane === lane && sameProjectScope(scope, projectScopeState.get()));
      return ok;
    } finally {
      lane.inFlight = null;
    }
  };
  // async-boundary: handled — refreshRawProjection never rejects (failures
  // become projection health); callers await the stored promise.
  lane.inFlight = run();
  return lane.inFlight;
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
  /** A watcher event landed after the read began; its answer may be stale. */
  invalidated: boolean;
}

let activeDocLoad: DocLoad | null = null;

/** A known move/deletion owns the old path even if its read or editor mount is still pending. */
function retireDocumentView(matches: (path: string) => boolean, preserveDraft = false): void {
  if (activeDocLoad && matches(activeDocLoad.path)) activeDocLoad = null;
  const editor = editorStore.get();
  if (editor && matches(editor.path) &&
      !(preserveDraft && editorStore.hasUnsavedChanges(editor.path))) editorStore.closeSession();
}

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
    activeDocLoad === load && isCurrentIntent(load.intent) && targeted() && sameProjectScope(load.scope, state.scope);
  try {
    let content: DocContent;
    do {
      load.invalidated = false;
      content = await withScanTimeout(window.api.invoke<
        { path: string; expectedScope: ProjectScope },
        DocContent
      >(CHANNELS.DOC_READ, { path: load.path, expectedScope: load.scope }), 'Document read');
      if (!stillWanted()) return false;
    } while (load.invalidated);
    if (!stillWanted()) return false;
    editorStore.openSession(content, { fragment: documentNavigationStore.getPending(load.path) });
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
  const load: DocLoad = { kind, path, scope, intent, promise: Promise.resolve(false), invalidated: false };
  // async-boundary: handled — runDocLoad never rejects (read failures become
  // docError); the promise is returned to the caller and to adopters.
  load.promise = runDocLoad(load, targeted);
  return load.promise;
}

async function commitDocNavigation(
  intent: number,
  path: string,
  sessionId?: string,
  reveal = true,
): Promise<boolean> {
  if (!selectPreparedSession(sessionId, path)) return false;

  const scope = state.scope;
  if (!scope) return false;
  if (reveal) revealDocumentInLeftPane(path);
  editorStore.closeSession();
  setState({ docLoading: true, docError: null, view: { kind: 'doc', path } });
  return startDocLoad('doc', intent, path, () => state.view.kind === 'doc' && state.view.path === path);
}

/**
 * `reveal: false` leaves the left pane's fold state alone. The running-sessions
 * area needs it: unfolding the tree on a click there would make the clicked row
 * disappear from under the pointer.
 */
async function navigateToDoc(
  intent: number,
  path: string,
  sessionId?: string,
  reveal = true,
): Promise<boolean> {
  if (state.view.kind === 'doc' && state.view.path === path && state.docError === null) {
    if (!state.docLoading && editorStore.get()?.path === path) {
      const selected = isCurrentIntent(intent) && selectPreparedSession(sessionId, path);
      if (selected && reveal) revealDocumentInLeftPane(path);
      return selected;
    }
    const adopted = adoptDocLoad('doc', path, intent);
    if (adopted) {
      if (!selectPreparedSession(sessionId, path)) return false;
      if (reveal) revealDocumentInLeftPane(path);
      return adopted;
    }
    // Loading with no read to adopt: start a fresh one below.
  }
  if (!(await mayCommitNavigation(intent))) return false;
  return commitDocNavigation(intent, path, sessionId, reveal);
}

function revealDocumentInLeftPane(path: string): void {
  const scope = state.scope;
  if (!scope) return;
  if (revealIfProjected(scope, path)) {
    if (revealIntent?.path === path) revealIntent = null;
    return;
  }
  // Not projected yet (e.g. created a moment ago): reveal once it is.
  if (parseDocPath(path)) revealIntent = { scope, path, deadline: Date.now() + REVEAL_INTENT_MS };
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
    if (!state.docLoading && editorStore.get()?.path === path) return isCurrentIntent(intent);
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
    if (takePendingOpenRefresh(result.scope)) {
      void requestScan(result.scope, { reason: 'fs-event' });
    }
  },

  commitOpened(result: Omit<ProjectOpenResult, 'projectSettings'>): void {
    const { scan, scope } = result;
    const idempotent = sameProjectScope(scope, state.scope);
    healthStore.resetForScope(scope);
    // Same scope: a rescan that started after this open's scan may already
    // have committed a newer snapshot, which then stands (commitScan).
    commitScan(scope, scan);
    if (idempotent) {
      projectScopeState.set(scope);
      projectScopeState.setSwitching(false);
      publish({ phase: 'ready', error: null, scope });
      return;
    }
    revealIntent = null;
    activeDocLoad = null;
    lensPrefs.switchProject(scope.root);
    beginNavigationIntent();
    collectionSelectionByScope.clear();
    todosReturnTarget = null;
    sessionViewStore.clear();
    editorStore.closeSession();
    projectScopeState.set(scope);
    projectScopeState.setSwitching(false);
    publish({
      phase: 'ready',
      error: null,
      scope,
      rawTree: null,
      rawTreeStatus: 'idle',
      // An opened folder starts at its hub; no document means no editor pane.
      view: { kind: 'root' },
      docLoading: false,
      docError: null,
    });
    if (leftPanePrefs.getMode(scope.root) === 'files') void requestRawTree(scope);
  },

  handleOpenFailed(message: string): void {
    projectScopeState.setSwitching(false);
    setState({ phase: state.scan ? 'ready' : 'error', error: message });
    // The switch rolled back: events the current project received meanwhile
    // were parked as pending; apply them now.
    const scope = state.scope;
    if (takePendingOpenRefresh(state.phase === 'ready' ? scope : null) && scope) {
      void requestScan(scope, { reason: 'fs-event' });
    }
  },

  /** Renderer reload: main already owns the project, so hydrate by query
   *  instead of replaying the external project.open verb. */
  async restoreActive(scope: ProjectScope, attempt = 0): Promise<void> {
    projectScopeState.set(scope);
    setState({ phase: 'opening', error: null, scope });
    try {
      // Bounded like every projection query: a restore scan that never
      // answers must not leave the window "opening" forever.
      const scan = await withScanTimeout(window.api.invoke<
        { expectedScope: ProjectScope; reason: ScanReason },
        IrisScanResult
      >(CHANNELS.PROJECT_SCAN, { expectedScope: scope, reason: 'restore' }));
      if (!sameProjectScope(scope, projectScopeState.get())) return;
      this.handleOpened({ scope, scan, sessions: [] });
    } catch (err) {
      if (!sameProjectScope(scope, projectScopeState.get())) return;
      this.handleOpenFailed(err instanceof Error ? err.message : String(err));
      // Same bounded retries as a failed scan; a later open/switch wins.
      const delay = SCAN_RETRY_DELAYS_MS[attempt];
      if (delay !== undefined) {
        setTimeout(() => {
          // Abandoned (another project) or already restored (a snapshot of
          // this scope was committed meanwhile, e.g. by an open).
          if (!sameProjectScope(scope, projectScopeState.get()) || sameProjectScope(baseScope, scope)) return;
          void this.restoreActive(scope, attempt + 1);
        }, delay);
      }
    }
  },

  /**
   * A file-system event whose scope is not the committed one (the ISR drops
   * it). If it belongs to a project still opening, remember it: the open
   * commit replays it when the scopes match.
   */
  noteUncommittedFsEvent(event: FsIrisChangedEvent): void {
    const scope = eventScope(event);
    if (scope) pendingOpenRefresh.add(scopeKey(scope));
  },

  /** Reconcile document bytes independently of the tree/metadata projection. */
  async refreshCurrentDocument(event?: FsIrisChangedEvent): Promise<void> {
    const scope = state.scope;
    if (state.phase !== 'ready' || !scope ||
      (event && !sameProjectScope(scope, eventScope(event)))) return;
    const path = selectedPathForView(state.view);
    if (!path || (event && !fsEventAffectsPath(event, path))) return;
    // A focus tick or the old name's unlink can arrive while followMovedDocs
    // waits for a scan. Only the move receipt may reopen that document.
    if (isBeingMoved(scope, path) && (!event || changeRemovesPath(path, event.changes))) return;
    const load = activeDocLoad;
    if (load && load.path === path && sameProjectScope(load.scope, scope)) {
      if (event) load.invalidated = true;
      return;
    }
    if (editorStore.get()?.path === path) {
      await editorStore.handleDiskChange(path, () => readDocFromDisk(path), { ifIdle: !event });
      return;
    }
    // A failed read or a scan that retired the file during an atomic replacement
    // has no editor to refresh. Recover the selection without a navigation intent.
    const kind = state.view.kind === 'collection' ? 'collection' : 'doc';
    setState({ docLoading: true, docError: null });
    await startDocLoad(kind, navigationIntent, path, () => selectedPathForView(state.view) === path);
  },

  /** ISR entry: a batch of .iris/ changes landed — re-project. */
  async refreshFromFs(event: FsIrisChangedEvent): Promise<void> {
    const scope = state.scope;
    const target = eventScope(event);
    if (state.phase !== 'ready') {
      // Opening/restoring: the scan in flight may already have listed the
      // changed folder. Remember the event instead of dropping it.
      if (target) pendingOpenRefresh.add(scopeKey(target));
      return;
    }
    if (!scope || !target || !sameProjectScope(scope, target)) return;
    void this.refreshCurrentDocument(event).catch((error) => {
      console.warn('[document-refresh] filesystem reconciliation failed', error);
    });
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

    // Editor-side reactions run independently above. If the selected doc vanished,
    // clear the selection.
    // A path counts as deleted only if it is still gone NOW: not a document
    // Iris is moving (followMovedDocs re-targets those, finding 6), and not
    // present in the latest projection (an unlink followed by a re-create in
    // a later batch, whose scan already landed).
    const stillGone = (path: string): boolean =>
      changeRemovesPath(path, event.changes) &&
      !isBeingMoved(scope, path) &&
      !(state.scan && findDocByPath(state.scan.workspaces, path));
    for (const [key, path] of collectionSelectionByScope) {
      if (stillGone(path)) collectionSelectionByScope.delete(key);
    }

    const selectedPath = selectedPathForView(state.view);
    const selectedWasDeleted =
      selectedPathBeforeRefresh !== null &&
      stillGone(selectedPathBeforeRefresh) &&
      selectedPath === selectedPathBeforeRefresh;
    if (selectedWasDeleted) {
      // An external deletion must not discard local text, including a live
      // editor update that has not reached its debounced notification yet.
      if (editorStore.hasUnsavedChanges(selectedPathBeforeRefresh)) return;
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
        // D1: no empty editor pane — return to the deleted document's
        // workspace hub while it still exists, otherwise to root.
        const workspacePath = workspaceOf(selectedPathBeforeRefresh);
        const view: MainView =
          workspacePath && state.scan && workspaceExists(state.scan.workspaces, workspacePath)
            ? hubView(workspacePath)
            : { kind: 'root' };
        setState({ view, docLoading: false, docError: null });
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
    if (reuseSession) {
      if (!editorStore.prepareForRemount()) return false;
    } else editorStore.closeSession();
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
    if (!editorStore.prepareForRemount()) return false;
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
  async activateSession(sessionId: string, options: { reveal?: boolean } = {}): Promise<boolean> {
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
      return navigateToDoc(intent, session.docPath, sessionId, options.reveal ?? true);
    }
    return navigateToHub(intent, session.workspacePath ?? DEFAULT_WORKSPACE_PATH, sessionId);
  },

  /**
   * The scope a new structural action may run in: the committed project, or
   * null while none is ready or a switch is in progress. Actions capture it
   * once, before their first await, and pass it along (follow-up finding 2).
   */
  actionScope(): ProjectScope | null {
    if (state.phase !== 'ready' || projectScopeState.isSwitching()) return null;
    return state.scope;
  },

  /** Whether an action started in `scope` may still touch the UI or dispatch. */
  isActionCurrent(scope: ProjectScope): boolean {
    return (
      state.phase === 'ready' &&
      !projectScopeState.isSwitching() &&
      sameProjectScope(scope, state.scope) &&
      sameProjectScope(scope, projectScopeState.get())
    );
  },

  /**
   * Register a document move before doc.move is dispatched and show it at
   * once as an overlay. Refused when the target name is already taken in the
   * projection, or the document is already being moved.
   */
  previewDocMove(
    scope: ProjectScope,
    path: string,
    sectionPath: string,
  ): { ok: true; opId: string; to: string } | { ok: false; reason: 'conflict' | 'busy' | 'invalid' } {
    if (!this.isActionCurrent(scope)) return { ok: false, reason: 'invalid' };
    const to = movedDocPath(path, sectionPath);
    if (!to || to === path) return { ok: false, reason: 'invalid' };
    if (isBeingMoved(scope, path)) return { ok: false, reason: 'busy' };
    const current = state.scan;
    if (current && moveTargetTaken(current, path, to)) return { ok: false, reason: 'conflict' };
    const opId = registerOp(scope, { kind: 'docMove', from: path, to, sectionPath }, (candidate) => candidate === path);
    publish();
    // The user dropped it there: open the target section.
    revealDocumentInLeftPane(to);
    return { ok: true, opId, to };
  },

  /**
   * Register a move of whole folders (section rename / delete-keep-docs):
   * no preview, but the fs-event handler must not read the source paths'
   * unlink as deletions while it runs.
   */
  beginMoveTransaction(scope: ProjectScope, moves: (path: string) => boolean): string {
    return registerOp(scope, null, moves);
  },

  /** Show a new subsection order at once, before section.reorder resolves. */
  previewSectionOrder(
    scope: ProjectScope,
    target: { workspacePath: string; type: DocType; parentPath: string; names: readonly string[] },
  ): string | null {
    if (!this.isActionCurrent(scope)) return null;
    const opId = registerOp(scope, { kind: 'sectionOrder', ...target, names: [...target.names] }, () => false);
    publish();
    return opId;
  },

  /**
   * The operation returned. Success keeps its overlay until a snapshot shows
   * the result (no jump back to the old position); failure drops it and
   * rescans so the projection shows the disk again.
   */
  settleOp(opId: string, outcome: 'success' | 'failure'): void {
    const op = pendingOps.get(opId);
    if (!op) return;
    if (outcome === 'failure') {
      dropOp(opId);
      publish();
      if (sameProjectScope(op.scope, projectScopeState.get())) void requestScan(op.scope, { reason: 'command' });
      return;
    }
    op.resolved = true;
    pruneOps();
    publish();
  },

  /**
   * Follow documents Iris itself moved (doc.move / section.rename / delete):
   * the open document, the collection selection and remembered selections
   * move to the new paths instead of reading as deleted. Bound to the scope
   * the move was issued in; a navigation the user made meanwhile wins.
   */
  async followMovedDocs(scope: ProjectScope, moves: readonly DocMove[]): Promise<void> {
    if (!this.isActionCurrent(scope)) return;
    const byFrom = new Map(moves.map((move) => [move.from, move.to]));
    // Capture even keystrokes not yet reported by the editor, before any
    // await can send a late save or a watcher refresh to the old path.
    const selected = selectedPathForView(state.view);
    const nextDraft = selected && byFrom.get(selected);
    const carried = selected && nextDraft && editorStore.followMovedDraft(selected, nextDraft);
    if (carried) {
      const view = state.view;
      if (view.kind === 'doc') setState({ view: { ...view, path: nextDraft } });
      if (view.kind === 'collection') setState({ view: {
        ...view, selectedPath: nextDraft, workspacePath: workspaceOf(nextDraft) ?? view.workspacePath,
      } });
    } else {
      retireDocumentView((path) => byFrom.has(path), true);
      const draft = editorStore.get();
      if (draft && byFrom.has(draft.path)) return;
    }
    moveReadingPositions(scope.root, moves);
    for (const [key, path] of collectionSelectionByScope) {
      const next = byFrom.get(path);
      const target = next && parseDocPath(next);
      if (next && target) {
        collectionSelectionByScope.delete(key);
        collectionSelectionByScope.set(collectionScopeKey(target.type, target.workspacePath), next);
      }
    }
    const intentBefore = navigationIntent;
    if (carried) {
      await Promise.all([
        requestScan(scope, { reason: 'command' }),
        editorStore.handleDiskChange(nextDraft, () => readDocFromDisk(nextDraft)),
      ]);
      return;
    }
    await requestScan(scope, { reason: 'command' });
    if (moves.length === 0 || !this.isActionCurrent(scope) || navigationIntent !== intentBefore) return;
    const view = state.view;
    if (view.kind === 'doc' && view.path) {
      const next = byFrom.get(view.path);
      if (next) {
        // The draft was flushed before the move; reopen at the new path.
        await commitDocNavigation(beginNavigationIntent(), next);
      }
    } else if (view.kind === 'collection' && view.selectedPath) {
      const next = byFrom.get(view.selectedPath);
      if (next) {
        const intent = beginNavigationIntent();
        const workspacePath = parseDocPath(next)?.workspacePath ?? view.workspacePath;
        setState({ view: { ...view, workspacePath, selectedPath: next }, docLoading: true, docError: null });
        await loadCollectionDoc(intent, next);
      }
    }
  },

  /** A successful delete receipt is authoritative before the watcher updates the tree. */
  forgetDeletedDocuments(scope: ProjectScope, path: string): void {
    if (sameProjectScope(scope, state.scope)) {
      retireDocumentView((candidate) => candidate === path || candidate.startsWith(path + '/'));
    }
    forgetReadingPositions(scope.root, path);
  },

  /** Rescan the project an action ran in (no-op once another one is open). */
  async rescanScope(scope: ProjectScope, options: { force?: boolean; reason?: ScanReason } = {}): Promise<void> {
    if (!this.isActionCurrent(scope)) return;
    await requestScan(scope, { reason: options.reason ?? 'command', ...(options.force ? { force: true } : {}) });
  },

  /** Expand the left pane to `path`, now or as soon as a snapshot contains it. */
  revealDoc(scope: ProjectScope, path: string): void {
    if (sameProjectScope(scope, state.scope)) revealDocumentInLeftPane(path);
  },

  /** Explicit re-projection (used by init/workspace commits). */
  async rescan(options: { force?: boolean; reason?: ScanReason } = {}): Promise<void> {
    if (state.phase !== 'ready') return;
    const scope = state.scope;
    if (!scope) return;
    await requestScan(scope, { reason: options.reason ?? 'command', ...(options.force ? { force: true } : {}) });
  },

  /** Select a document without altering that document's remembered terminal. */
  async selectDoc(path: string, options: { reveal?: boolean } = {}): Promise<boolean> {
    return navigateToDoc(beginNavigationIntent(), path, undefined, options.reveal ?? true);
  },

  /** Navigate to a document target without changing ordinary selection semantics. */
  async navigateDoc(target: { path: string; fragment: string }): Promise<boolean> {
    const intent = beginNavigationIntent();
    const fragmentId = documentNavigationStore.begin(target.path, target.fragment);
    const navigated = await navigateToDoc(intent, target.path);
    if (!isCurrentIntent(intent)) return false;
    let session = editorStore.get();
    if (!navigated || !session || session.path !== target.path) {
      documentNavigationStore.clear();
      return false;
    }
    if (
      session.mode === 'source' && docFormatOf(session.path) === 'markdown' &&
      documentNavigationStore.getPending(session.path)
    ) {
      editorStore.toggleMode('fragment');
      session = editorStore.get();
    }
    if (session && !session.htmlPreview) documentNavigationStore.activate(fragmentId, session.generation);
    else documentNavigationStore.clear();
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
    await requestRawTree(scope);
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
