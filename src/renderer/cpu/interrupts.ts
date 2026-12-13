/**
 * @file cpu/interrupts.ts
 * @purpose Deliver filesystem changes to the renderer:
 *   chokidar watches in main → IPC pushes batched events → renderer raises
 *   an interrupt → the projection ISR re-scans.
 *
 * External events never go through pipeline.dispatch — interrupts are the
 * designated entry. Dedup (M2: hash-compare against in-memory doc state to
 * swallow our own write echoes) is ISR business logic; in M1 the app never
 * writes, so every event is a genuine external change and a plain rescan is
 * correct.
 */
import { editorStore } from '@renderer/stores/editor-store';
import { CHANNELS, EVENTS } from '@shared/protocol';
import type {
  FsIrisChangedEvent,
  StructureChangeEvent,
  IrisAgentPhaseChangedPayload,
  IrisAgentSessionChangedPayload,
  IrisAgentSessionDestroyedPayload,
  SessionDestroyedPayload,
  SessionExitedPayload,
  TerminalSessionInfo,
  SessionStateChangedPayload,
} from '@shared/types';
import { pipeline } from './index';
import { projectStore } from '@renderer/stores/project-store';
import { acceptSessionClosure, acceptSessionRecord, applySessionChange, sessionStore } from '@renderer/stores/session-store';
import { hydrateIrisAgentSessions, irisAgentStore } from '@renderer/stores/iris-agent-store';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { projectSettingsStore } from '@renderer/stores/project-settings-store';
import type { ServiceHealthChangedEvent } from '@shared/app-error';
import { healthStore } from '@renderer/stores/health-store';
import { refreshPromptProjectionHealth } from '@renderer/lib/project-actions';
import { PROJECT_SETTINGS_PATH } from '@shared/layout';
import { startBrowserScanReconciler } from '@renderer/lib/scan-reconciler';
import { subscribeProjectionReconcile } from '@renderer/lib/projection-reconcile';

export function wireInterrupts(): void {
  window.api.on<ServiceHealthChangedEvent>(EVENTS.SERVICE_HEALTH_CHANGED, (event) => {
    if (!sameProjectScope(event.projectScope, projectScopeState.get())) return;
    healthStore.handleServiceEvent(event);
  });
  // Remembered commands changed (here or in another window of this project).
  window.api.on<{ root: string }>(EVENTS.COMMAND_TRUST_CHANGED, ({ root }) => {
    if (projectScopeState.get()?.root === root) void projectSettingsStore.refresh();
  });
  window.api.on(EVENTS.PROMPT_CHANGED, () => {
    void refreshPromptProjectionHealth();
  });
  // Session lifecycle events → interrupts → projection ISR. (Output bytes
  // bypass this path entirely — they stream straight to the terminal view;
  // routing 60 batches/s through the interrupt controller buys nothing.)
  window.api.on<TerminalSessionInfo>(EVENTS.SESSION_CREATED, acceptSessionRecord);
  window.api.on<SessionStateChangedPayload>(EVENTS.SESSION_STATE_CHANGED, (event) => {
    if (!sameProjectScope(event.scope, projectScopeState.get())) return;
    pipeline.interrupts.raise({
      type: 'session.state-changed',
      source: 'session-manager',
      data: event,
    });
  });
  window.api.on<SessionExitedPayload>(EVENTS.SESSION_EXITED, (event) => {
    if (!sameProjectScope(event.scope, projectScopeState.get())) return;
    pipeline.interrupts.raise({ type: 'session.exited', source: 'session-manager', data: event });
  });
  window.api.on<SessionDestroyedPayload>(EVENTS.SESSION_DESTROYED, (event) => {
    if (!sameProjectScope(event.scope, projectScopeState.get())) return;
    pipeline.interrupts.raise({
      type: 'session.destroyed',
      source: 'session-manager',
      data: event,
    });
  });
  window.api.on<IrisAgentSessionChangedPayload>(EVENTS.IRIS_AGENT_SESSION_CHANGED, (event) => {
    if (!sameProjectScope(event.scope, projectScopeState.get())) return;
    if (irisAgentStore.handleProjectionUpdate(event.update) === 'gap') void hydrateIrisAgentSessions();
  });
  window.api.on<IrisAgentPhaseChangedPayload>(EVENTS.IRIS_AGENT_PHASE_CHANGED, (event) => {
    if (!sameProjectScope(event.scope, projectScopeState.get())) return;
    irisAgentStore.handlePhaseChanged(event);
  });
  window.api.on<IrisAgentSessionDestroyedPayload>(EVENTS.IRIS_AGENT_SESSION_DESTROYED, (event) => {
    if (!sameProjectScope(event.scope, projectScopeState.get())) return;
    if (!irisAgentStore.has(event.sessionId)) {
      void hydrateIrisAgentSessions();
      return;
    }
    irisAgentStore.handleDestroyed(event.sessionId);
  });

  pipeline.interrupts.register({
    name: 'session-projection',
    events: 'session.*',
    onInterrupt: (event) => {
      if (event.type === 'session.state-changed') {
        const { scope, revision, sessionId, patch } = event.data as SessionStateChangedPayload;
        applySessionChange(scope, revision, () => sessionStore.handlePatch(sessionId, patch));
      } else if (event.type === 'session.destroyed') {
        acceptSessionClosure(event.data as SessionDestroyedPayload);
      }
      // session.exited needs no extra handling: the state-changed broadcast
      // carries state='exited' + exitCode in the same breath.
    },
  });
  const peerMoves = new Map<string, string>();
  window.api.on<StructureChangeEvent>(EVENTS.STRUCTURE_CHANGE, event => {
    const { id, scope } = event;
    if (event.phase === 'prepare') {
      if (!sameProjectScope(scope, projectScopeState.get())) return;
      const affected = new Set(event.paths);
      const path = editorStore.get()?.path;
      const ready = !path || !affected.has(path) || !editorStore.hasUnsavedChanges(path);
      if (ready) peerMoves.set(id, projectStore.beginMoveTransaction(scope, candidate => affected.has(candidate)));
      void window.api.invoke(CHANNELS.STRUCTURE_READY, { expectedScope: scope, id, ready }).catch(() => {
        const op = peerMoves.get(id);
        if (op) projectStore.settleOp(op, 'failure');
        peerMoves.delete(id);
      });
      return;
    }
    const op = peerMoves.get(id);
    peerMoves.delete(id);
    if (!op) return;
    if (event.phase === 'failure' || !sameProjectScope(scope, projectScopeState.get())) {
      projectStore.settleOp(op, 'failure');
      return;
    }
    void projectStore.followMovedDocs(scope, event.moves)
      .then(() => projectStore.settleOp(op, 'success'))
      .catch(() => projectStore.settleOp(op, 'failure'));
  });
  window.api.on<FsIrisChangedEvent>(EVENTS.FS_IRIS_CHANGED, (event) => {
    const scope = projectScopeState.get();
    if (
      !scope ||
      event.projectRoot !== scope.root ||
      event.projectGeneration !== scope.generation
    ) {
      // Possibly the project being opened: its commit replays this event.
      projectStore.noteUncommittedFsEvent(event);
      return;
    }
    pipeline.interrupts.raise({
      type: 'fs.iris.changed',
      source: 'file-watcher',
      data: event,
    });
  });

  pipeline.interrupts.register({
    name: 'iris-projection',
    events: 'fs.iris.*',
    onInterrupt: (event) => {
      const data = event.data as FsIrisChangedEvent;
      // Tree projection: rescans are cheap and idempotent — no dedup needed.
      void projectStore.refreshFromFs(data);
      if (data.resync || data.changes.some((change) => change.path === PROJECT_SETTINGS_PATH)) {
        void projectSettingsStore.refresh();
      }
    },
  });

  // Safety net: catch anything the watcher path missed on focus and
  // periodically (issue 2026-12-02 新建文档扫描不到的潜在问题).
  subscribeProjectionReconcile(() => {
    void projectStore.refreshCurrentDocument().catch((error) => {
      console.warn('[document-refresh] periodic reconciliation failed', error);
    });
  });
  startBrowserScanReconciler(
    (options) => projectStore.rescan(options),
    () => projectStore.get().phase === 'ready',
  );
}
