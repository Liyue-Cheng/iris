/**
 * @file src/main/terminal-session-manager.ts
 * @purpose PTY session pool — sessions are grouped by document or workspace within a window.
 *
 * Terminal activity and replay (adapted from Marina):
 * - State machine: active(命令在产出) / idle(等输入) / exited(进程结束,
 *   scrollback 保留、无时限墓地、只能用户关闭)。Initial state is idle —
 *   "active" means THE USER'S COMMAND is running, not "bytes arrived".
 * - Three quiet windows that keep heuristics honest (bytes still flow to
 *   scrollback + renderer, they just don't mark the session active):
 *     startup grace 1500ms (shell banner), resize echo 500ms (ConPTY
 *     reflow; opened even for no-op resizes — remounts poke TUIs into
 *     full repaints), input echo 200ms (keystroke echo; Enter CLOSES the
 *     window so real command output lights up instantly).
 * - idle threshold 2s (configurable ≥100ms) from settings.
 * - PER-2: 8ms IPC aggregation; scrollbackLastSeq advances atomically with
 *   emit, pending bytes are invisible to the renderer (no double-write).
 * - CURSOR-1 state-replay: a headless xterm mirrors every session; remounts
 *   replay a SerializeAddon snapshot of the full terminal STATE (modes,
 *   alt-buffer, cursor) instead of raw byte rings — Claude Code/codex are
 *   alt-buffer TUIs, raw replay corrupts them.
 *
 * Iris-specific: session-context env injection — document sessions carry
 * FOCUS_DOC; workspace hubs carry IRIS_WORKSPACE_PATH. Both carry their
 * owning IRIS_PROJECT_ROOT so hooks can resolve paths from any cwd. Dynamic context rides
 * process env (lives and dies with the session); static contracts ride the
 * prompt entry files. Two lifetimes, two pipes.
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { spawn as defaultSpawnPty, type IPty, type IDisposable } from 'node-pty';
import type {
  AgentConfig,
  ProjectScope,
  SessionDestroyedPayload,
  SessionExitedPayload,
  TerminalSessionInfo,
  SessionOutputPayload,
  SessionReplaySnapshot,
  SessionStateChangedPayload,
} from '@shared/types';
import type { SettingsManager } from './settings-manager';
import { createPlatformServices, type PlatformServices } from './platform';
import { buildSpawnEnv, injectTerminalHintEnv, validateDimensions } from './pty-utils';
import { isUsableTerminalViewport } from '@shared/terminal/viewport-size';
import { childEnvironment } from './platform/child-env';
import { isProcessAlive } from './platform/process-tree';
import { setTimeout as delay } from 'node:timers/promises';
import { logger } from './logger';
import { mainT } from './i18n';
import { normalizedIdleThresholdMs, SessionActivityController } from './terminal/session-activity';
import { looksLikeShellStartupGarbage, sanitizeTerminalTitle } from './terminal/terminal-title';
// @xterm/headless is plain CommonJS (no ESM exports map) — default-import
// the module and destructure (Marina's lesson; named imports throw under
// the Electron main ESM loader).
import { TerminalOutputPump } from './terminal/output-pump';
import { TerminalMirror } from './terminal/terminal-mirror';
import { TerminalProtocol } from './terminal/terminal-protocol';
import { terminalShellKindFromExecutable } from '@shared/terminal/shell-quoting';
import { TerminalFlowController } from './terminal/flow-controller';
import { TerminalFlightRecorder } from './terminal/flight-recorder';
import { terminalProtocolColors } from '@shared/terminal/terminal-palette';
import { reduceTerminalProcess } from '@shared/terminal/process-reducer';
import { ReplayCoordinator } from './terminal/replay-coordinator';
import type { SessionRecord } from './terminal/session-record';
import { DEFAULT_WORKSPACE_PATH, workspaceOf } from '@shared/layout';
import { observePtyErrors } from './terminal/pty-errors';
import {
  ProgramStatusTracker,
  parseProgramStatusPayload,
  programStatusReply,
} from './terminal/program-status';

const SPAWN_ENV_SKIP = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL'];

/** Anti-flicker parameters — verified in Marina, copied as-is. */
const RESIZE_QUIET_MS = 500;
const STARTUP_GRACE_MS = 1500;
const INPUT_QUIET_MS = 200;
/** sessionOutput IPC aggregation window (125fps — invisible, but burst
 *  output drops from hundreds of IPC/s to ~30-60). */
const EMIT_BATCH_MS = 8;
const OUTPUT_HIGH_WATER_BYTES = 384 * 1024;
const OUTPUT_LOW_WATER_BYTES = 96 * 1024;
/** Renderer xterm scrollback is 5000 — headless mirror must match so the
 *  serialized replay covers everything the user can scroll to. */
const SCROLLBACK_LINES = 5000;
/** Hard cap on the replay parser-drain fence (see prepareReplayNow).
 *  The fence almost always resolves in <1ms; this only fires if xterm drops
 *  the fence callback, so we reject the snapshot instead of hanging the IPC
 *  reply until the renderer's 5s failsafe (持久-2026-06-25). */
const REPLAY_FENCE_CAP_MS = 250;
/** Alt-buffer replay waits for the TUI's resize redraw to go quiet before
 *  serializing. The cap covers both the nudge and final target resize. */
const REPLAY_REDRAW_QUIET_MS = 50;
const REPLAY_REDRAW_CAP_MS = 500;
const REPLAY_NUDGE_QUIET_MS = 20;
const REPLAY_NUDGE_CAP_MS = 150;
/** Allow node-pty's exit event a bounded window after requesting PTY closure. */
const PTY_EXIT_WAIT_MS = 2000;
// Restart must confirm both the shell and clients exited. Give graceful
// shutdown more time without slowing down normal tab and window closes.
const COMMAND_RESTART_WAIT_MS = 5000;

interface OutputQuietResult {
  sawOutput: boolean;
  capped: boolean;
  elapsedMs: number;
}

interface OutputQuietWaiter {
  promise: Promise<OutputQuietResult>;
  cancel: () => void;
}

export type PtySpawnFn = (
  file: string,
  args: string[] | string,
  options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string>;
    useConpty?: boolean;
    /** Use node-pty's bundled ConPTY DLL on Windows. */
    useConptyDll?: boolean;
  },
) => IPty;

export class TerminalSessionError extends Error {
  constructor(
    public readonly code:
      | 'SessionNotFound'
      | 'ReplayAttachmentExpired'
      | 'AgentNotFound'
      | 'CwdNotAccessible'
      | 'PtySpawnFailed'
      | 'ManagerClosing'
      | 'NoShellAvailable',
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(`[TerminalSessionManager] ${code}: ${message}`);
    this.name = 'TerminalSessionError';
  }
}

export interface CreateSessionInput {
  /** Doc rel path (forward slashes) or null for a workspace-hub session. */
  docPath: string | null;
  /** Hub workspace when docPath is null (`.iris/default` = default), or the owning
   *  workspace retained as a fallback when a document session is orphaned.
   *  Injected as IRIS_WORKSPACE_PATH only for hub sessions, never for a
   *  document session. */
  workspacePath?: string | null;
  agentId: string;
  projectRoot: string;
  projectGeneration: number;
  cols: number;
  rows: number;
}

export interface CreateCommandSessionInput
  extends Omit<CreateSessionInput, 'agentId' | 'docPath' | 'workspacePath'> {
  actionIndex: number;
  actionId?: string;
  description: string;
  command: string;
}

/**
 * Locate the shell that hosts agent commands. Windows: pwsh → powershell →
 * cmd, probed on PATH via the spawn env. POSIX: $SHELL → /bin/bash.
 */
export class TerminalSessionManager extends EventEmitter {
  private revision = 0;
  get projectionRevision(): number { return this.revision; }

  private readonly sessions = new Map<string, SessionRecord>();
  private readonly recentClosures = new Map<string, SessionDestroyedPayload>();

  lastClosure(sessionId: string): SessionDestroyedPayload | undefined {
    return this.recentClosures.get(sessionId);
  }
  private readonly replayCoordinator = new ReplayCoordinator();
  private readonly windowId: number | undefined;
  private readonly spawnFn: PtySpawnFn;
  private readonly platform: PlatformServices;
  private readonly ptyExitWaitMs: number;
  private readonly restartWaitMs: number;
  private readonly spawnEnvSource: () => Record<string, string | undefined>;
  private shutdownPromise: Promise<void> | null = null;
  private shuttingDown = false;

  constructor(
    private readonly settingsManager: SettingsManager,
    options?: {
      windowId?: number;
      spawnFn?: PtySpawnFn;
      platform?: PlatformServices;
      processTreeKillFn?: ((pid: number) => Promise<void>) | null;
      ptyExitWaitMs?: number;
      /** Base env for spawned shells. Default: process.env merged with the
       *  current Windows registry environment (see platform/child-env.ts). */
      spawnEnv?: () => Record<string, string | undefined>;
    },
  ) {
    super();
    this.windowId = options?.windowId;
    this.spawnFn = options?.spawnFn ?? (defaultSpawnPty as PtySpawnFn);
    this.platform = options?.platform ?? createPlatformServices();
    if (options?.processTreeKillFn !== undefined) {
      this.platform = {
        ...this.platform,
        processTree: options.processTreeKillFn === null ? { kill: async () => undefined } : { kill: options.processTreeKillFn },
      };
    }
    this.ptyExitWaitMs = options?.ptyExitWaitMs ?? PTY_EXIT_WAIT_MS;
    this.restartWaitMs = options?.ptyExitWaitMs ?? COMMAND_RESTART_WAIT_MS;
    this.spawnEnvSource = options?.spawnEnv ?? (() => childEnvironment.resolve(process.env));
  }

  createSession(input: CreateSessionInput): TerminalSessionInfo {
    const settings = this.settingsManager.get();
    const agent: AgentConfig | undefined = settings.agents.find((a) => a.id === input.agentId);
    if (!agent) {
      throw new TerminalSessionError(
        'AgentNotFound',
        mainT('error.agentNotFound', { agentId: input.agentId }),
      );
    }
    return this.createConfiguredSession(input, agent);
  }

  /** Start an independent interactive PTY, or a dedicated foreground run. */
  createCommandSession(
    input: CreateCommandSessionInput,
    replacement?: { id: string; previous?: string },
  ): TerminalSessionInfo {
    const launcher: AgentConfig = {
      id: `project-action:${input.actionId ?? input.actionIndex}`,
      label: input.description,
      command: input.command,
    };
    return this.createConfiguredSession(
      {
        docPath: null,
        workspacePath: DEFAULT_WORKSPACE_PATH,
        agentId: launcher.id,
        projectRoot: input.projectRoot,
        projectGeneration: input.projectGeneration,
        cols: input.cols,
        rows: input.rows,
      },
      launcher,
      replacement,
    );
  }

  commandSession(root: string, id: string): TerminalSessionInfo | undefined {
    return this.list().find(info => info.projectRoot === root && info.toolbarCommand?.id === id);
  }

  reconcileCommands(scope: ProjectScope, ids: ReadonlySet<string>): void {
    for (const record of this.sessions.values()) {
      const info = record.info;
      if (info.projectRoot === scope.root && info.projectGeneration === scope.generation &&
          info.toolbarCommand && !ids.has(info.toolbarCommand.id)) {
        this.emitStateChanged(record, { toolbarCommand: undefined });
      }
    }
  }

  /** Keep the old mirror until a new PTY actually exists. Never use ordinary
   * close completion as proof of exit: that path may dispose after timeout. */
  async restartCommandSession(
    input: CreateCommandSessionInput & { actionId: string },
    expected: string | null,
    verify: () => Promise<void>,
  ): Promise<TerminalSessionInfo> {
    const id = input.actionId;
    const current = this.commandSession(input.projectRoot, id);
    const old = current && this.sessions.get(current.id);
    const assertOwner = (): void => {
      const bound = this.commandSession(input.projectRoot, id);
      if ((bound?.id ?? null) !== expected || bound?.closing || this.shuttingDown ||
          (bound && bound.projectGeneration !== input.projectGeneration)) {
        throw new Error(mainT('projectSettings.runChanged'));
      }
    };
    assertOwner();
    if (!old) return this.createCommandSession(input, { id });
    if (old.info.restarting) throw new Error(mainT('projectSettings.runChanged'));
    this.emitStateChanged(old, { restarting: true });
    try {
      if (old.pty) {
        let clients: number[] = [];
        try {
          clients = await this.platform.processTree.clients?.(old.info.pid) ?? [];
        } catch {
          if (old.pty) throw new Error(mainT('projectSettings.stopUnconfirmed'));
        }
        await verify();
        assertOwner();
        old.pendingClients = [...new Set([...(old.pendingClients ?? []), ...clients])];
      }
      const deadline = performance.now() + this.restartWaitMs;
      if (old.pty && !(await this.stopPty(old, this.restartWaitMs))) throw new Error(mainT('projectSettings.stopUnconfirmed'));
      while (old.pendingClients?.length) {
        // Once a PID disappears never check it again, even on a later retry.
        old.pendingClients = old.pendingClients.filter(isProcessAlive);
        if (!old.pendingClients.length) break;
        const remaining = deadline - performance.now();
        if (remaining <= 0) throw new Error(mainT('projectSettings.stopUnconfirmed'));
        await delay(Math.min(40, remaining));
        assertOwner();
      }
      await verify();
      assertOwner();
      let next: TerminalSessionInfo;
      try {
        next = this.createCommandSession(input, { id, previous: old.info.id });
      } catch (error) {
        throw new Error(mainT('projectSettings.stoppedButFailed', {
          reason: error instanceof Error ? error.message : String(error),
        }), { cause: error });
      }
      await this.destroySession(old, 'command-restarted');
      return next;
    } finally {
      if (this.sessions.has(old.info.id) && !old.info.closing) this.emitStateChanged(old, { restarting: false });
    }
  }

  private createConfiguredSession(
    input: CreateSessionInput, agent: AgentConfig,
    replacement?: { id: string; previous?: string },
  ): TerminalSessionInfo {
    if (this.shuttingDown) {
      throw new TerminalSessionError('ManagerClosing', 'Terminal manager is shutting down.');
    }
    const dims = validateDimensions(input.cols, input.rows);
    const cwd = input.projectRoot;
    try {
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
        throw new TerminalSessionError(
          'CwdNotAccessible',
          mainT('error.projectRootInvalid', { cwd }),
          { cwd },
        );
      }
    } catch (err) {
      if (err instanceof TerminalSessionError) throw err;
      throw new TerminalSessionError(
        'CwdNotAccessible',
        mainT('error.projectRootReadFailed', { cwd }),
        { cwd },
      );
    }

    const env = buildSpawnEnv(this.spawnEnvSource(), SPAWN_ENV_SKIP);
    injectTerminalHintEnv(env, { programName: 'Iris' });
    // Hooks may run outside the initial cwd. Always bind context to this
    // session's project, overwriting any root inherited from the parent.
    env.IRIS_PROJECT_ROOT = input.projectRoot;
    // Document focus and hub scope are mutually exclusive. Clear the other
    // variable explicitly so a child cannot inherit stale Iris context from
    // the Electron process. Bare launch: opening is not running.
    if (input.docPath) {
      env.FOCUS_DOC = input.docPath;
      delete env.IRIS_WORKSPACE_PATH;
    } else {
      delete env.FOCUS_DOC;
      env.IRIS_WORKSPACE_PATH = input.workspacePath ?? DEFAULT_WORKSPACE_PATH;
    }

    const host = this.platform.shell.resolve(env);
    const args = this.platform.shell.interactiveArgs(host, agent.command, !!replacement);

    let pty: IPty;
    try {
      pty = this.spawnFn(host.executable, args, {
        name: 'xterm-256color',
        cols: dims.cols,
        rows: dims.rows,
        cwd,
        env,
        // Explicit ConPTY: avoids winpty fallback flashing a conhost window.
        ...this.platform.capabilities.supportsConpty ? { useConpty: true, useConptyDll: true } : {},
      });
    } catch (err) {
      throw new TerminalSessionError(
        'PtySpawnFailed',
        mainT('error.ptySpawnFailed', {
          shellPath: host.executable,
          agentId: agent.id,
          cwd,
          error: err instanceof Error ? err.message : String(err),
        }),
        { shellPath: host.executable, cwd },
      );
    }

    const sessionId = randomUUID();
    const previous = replacement?.previous ? this.sessions.get(replacement.previous)?.info : undefined;
    const info: TerminalSessionInfo = {
      id: sessionId,
      ...(replacement && {
        toolbarCommand: { id: replacement.id, command: agent.command },
        ...(previous && { replacesSessionId: previous.id, toolbarPositionAt: previous.toolbarPositionAt ?? previous.createdAt }),
      }),
      docPath: input.docPath,
      // Keep the owning workspace on document sessions so an external delete
      // can move the live session to the correct hub without losing scope.
      // Hub sessions default to the root workspace when none is given.
      workspacePath: input.workspacePath ?? (input.docPath ? null : DEFAULT_WORKSPACE_PATH),
      agentId: agent.id,
      displayName: agent.label,
      terminalTitle: null,
      shellKind: terminalShellKindFromExecutable(host.executable),
      projectRoot: cwd,
      projectGeneration: input.projectGeneration,
      cols: dims.cols,
      rows: dims.rows,
      pid: pty.pid,
      // BETA-008 semantics: idle until a real (non-quiet-window) byte
      // arrives — a freshly opened session is "waiting", not "working".
      state: 'idle',
      // No record yet: the output heuristic owns the indicator until the
      // program actually reports (if it ever does).
      programStatus: null,
      createdAt: Date.now(),
    };

    let managed: SessionRecord;
    const recorder = new TerminalFlightRecorder();
    recorder.record('created', { pid: info.pid, cols: info.cols, rows: info.rows });
    const activity = new SessionActivityController(
      info.createdAt,
      () =>
        normalizedIdleThresholdMs(
          this.settingsManager.get().advanced.activeIdleThresholdSeconds,
        ),
      (state) => {
        if (managed.processState !== 'running') return;
        recorder.record('activity', { state });
        managed.info.state = state;
        this.emitStateChanged(managed, { state });
      },
      {
        startupGraceMs: STARTUP_GRACE_MS,
        resizeQuietMs: RESIZE_QUIET_MS,
        inputQuietMs: INPUT_QUIET_MS,
      },
    );
    const flow = new TerminalFlowController(
      () => {
        try {
          pty.pause();
          recorder.record('flow-paused');
        } catch (err) {
          logger.warn('session', `pty pause failed sid=${sessionId}`, err);
        }
      },
      () => {
        try {
          pty.resume();
          recorder.record('flow-resumed');
        } catch (err) {
          logger.warn('session', `pty resume failed sid=${sessionId}`, err);
        }
      },
    );
    const flowLimits = {
      highBytes: OUTPUT_HIGH_WATER_BYTES,
      lowBytes: OUTPUT_LOW_WATER_BYTES,
    };
    managed = {
      info,
      pty,
      disposables: [],
      output: new TerminalOutputPump(
        sessionId,
        () => ({ root: info.projectRoot, generation: info.projectGeneration }),
        (payload) => this.emit('sessionOutput', payload),
        EMIT_BATCH_MS,
        { ...flowLimits, setBlocked: (blocked) => flow.setBlocked('renderer', blocked) },
        false,
      ),
      activity,
      mirror: new TerminalMirror(info.cols, info.rows, SCROLLBACK_LINES, {
        ...flowLimits,
        setBlocked: (blocked) => flow.setBlocked('mirror', blocked),
      }),
      flow,
      outputAttachmentId: null,
      recorder,
      processState: 'running',
      closePromise: null,
    };
    if (replacement?.previous) {
      // Match the renderer's replacement order on reload and gap recovery.
      const entries = [...this.sessions];
      this.sessions.clear();
      for (const [key, value] of entries) {
        if (key === replacement.previous) this.sessions.set(sessionId, managed);
        this.sessions.set(key, value);
      }
    } else {
      this.sessions.set(sessionId, managed);
    }

    observePtyErrors(pty, (error) => {
      logger.error('session', `PTY stream failed sid=${sessionId} windowId=${this.windowId}`, error);
      // A failed transport cannot continue accepting work. Close only this
      // PTY; its normal onExit path retains the final mirror for inspection.
      try { pty.kill(); } catch (killError) {
        logger.warn('session', `PTY stream cleanup failed sid=${sessionId}`, killError);
      }
    });

    managed.disposables.push(
      new TerminalProtocol(
        managed.mirror,
        () => terminalProtocolColors(this.settingsManager.get().appearance?.theme),
        (reply) => {
          if (managed.processState !== 'running' || !managed.pty) return;
          try {
            managed.pty.write(reply);
            managed.recorder.record('protocol-reply', { count: 1 });
          } catch (error) {
            logger.warn('session', `terminal protocol reply failed sid=${sessionId}`, error);
          }
        },
        (listener) => {
          this.settingsManager.on?.('settingsChanged', listener);
          return { dispose: () => { this.settingsManager.off?.('settingsChanged', listener); } };
        },
      ),
      pty.onData((data) => this.handlePtyData(managed, data)),
      pty.onExit(({ exitCode, signal }) => this.handlePtyExit(managed, exitCode, signal)),
      // Live terminal title (OSC 0/2): the headless mirror parses every byte,
      // so its onTitleChange fires for each title sequence. The renderer's
      // xterm only exists for the shown session — tracking it here keeps every
      // session's title live and surviving switches (Marina TIT-1).
      managed.mirror.onTitleChange((title) => this.handleTitle(managed, title)),
    );

    // OSC 7501: only commands configured to report get the parser. With the
    // setting off the program never learns the terminal supports the protocol
    // (probes stay unanswered) and any report it sends anyway is ignored.
    if (agent.statusProtocol === 'osc7501') {
      const tracker = new ProgramStatusTracker();
      managed.programStatusTracker = tracker;
      managed.disposables.push(
        managed.mirror.registerOscHandler(7501, (data) => this.handleProgramStatus(managed, tracker, data)),
        managed.mirror.registerOscHandler(133, (data) => this.handlePromptMark(managed, tracker, data)),
      );
      managed.recorder.record('program-status-enabled', { agentId: agent.id });
    }

    info.revision = ++this.revision;
    this.emit('sessionCreated', { ...info });
    return { ...info };
  }

  /** Close & destroy (user gesture or app quit) — the only removal path. */
  closeSession(sessionId: string, reason: 'user-closed' | 'document-status' = 'user-closed'): Promise<void> {
    const managed = this.sessions.get(sessionId);
    if (!managed) {
      return Promise.reject(new TerminalSessionError(
        'SessionNotFound',
        `Terminal session ${sessionId} does not exist.`,
      ));
    }
    return this.destroySession(managed, reason);
  }

  /**
   * Re-anchor a live session to another doc (or the project root with null).
   * Marina's anchoring model: the path edits the doc — the PTY itself is
   * untouched, so the process keeps its original FOCUS_DOC env; the protocol
   * explicitly tolerates that ("没被读，人补一句话就行"). Used by the
   * delete-file gesture to keep orphaned terminals alive under a hub.
   */
  reanchor(
    sessionId: string,
    docPath: string | null,
    workspacePath?: string | null,
  ): TerminalSessionInfo {
    const managed = this.sessions.get(sessionId);
    if (!managed) throw new Error(`[session:reanchor] unknown session ${sessionId}`);
    managed.info.docPath = docPath;
    if (workspacePath !== undefined) {
      managed.info.workspacePath = workspacePath ?? DEFAULT_WORKSPACE_PATH;
    }
    if (docPath !== null) {
      managed.info.orphanedDocPath = null;
    } else {
      managed.info.workspacePath = managed.info.workspacePath ?? DEFAULT_WORKSPACE_PATH;
      // This is an explicit user re-anchor, so it clears any previous
      // deleted-document warning.
      managed.info.orphanedDocPath = null;
    }
    this.emitStateChanged(managed, {
      docPath,
      toolbarCommand: undefined,
      workspacePath: managed.info.workspacePath,
      ...(managed.info.orphanedDocPath === undefined
        ? {}
        : { orphanedDocPath: managed.info.orphanedDocPath }),
    });
    return { ...managed.info };
  }

  /**
   * Follow documents that Iris itself moved (doc.move / section.rename): a
   * live session keeps its PTY and simply points at the new path. Runs
   * before the watcher batch arrives, so the old path's unlink never
   * orphans these sessions.
   */
  retargetDocuments(
    moves: ReadonlyArray<{ from: string; to: string }>,
    scope?: ProjectScope,
  ): void {
    if (moves.length === 0) return;
    const byFrom = new Map(moves.map((move) => [move.from, move.to]));
    for (const managed of this.sessions.values()) {
      if (
        scope &&
        (managed.info.projectRoot !== scope.root ||
          managed.info.projectGeneration !== scope.generation)
      ) {
        continue;
      }
      const docPath = managed.info.docPath;
      const next = docPath ? byFrom.get(docPath) : undefined;
      if (!next) continue;
      const workspacePath = workspaceOf(next) ?? managed.info.workspacePath;
      this.emitStateChanged(managed, { docPath: next, workspacePath });
    }
  }

  /**
   * Preserve live PTYs whose document disappeared outside Iris. The watcher
   * sends a debounced batch, so directory removals and same-batch restores are
   * handled here before the batch is broadcast to the renderer.
   */
  reanchorDeletedDocuments(
    changes: ReadonlyArray<{
      kind: 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir';
      path: string;
    }>,
    scope?: ProjectScope,
  ): void {
    const removedFiles = new Set(
      changes.filter((change) => change.kind === 'unlink').map((change) => change.path),
    );
    const restoredDirs = new Set(
      changes
        .filter((change) => change.kind === 'addDir')
        .map((change) => change.path.replace(/\/+$/, '')),
    );
    const removedDirs = changes
      .filter((change) => change.kind === 'unlinkDir')
      .map((change) => change.path.replace(/\/+$/, ''))
      .filter((path) => !restoredDirs.has(path));
    const restored = new Set(
      changes
        .filter((change) => change.kind === 'add' || change.kind === 'change')
        .map((change) => change.path),
    );
    const restoredPaths = [...restored, ...restoredDirs];

    for (const managed of this.sessions.values()) {
      if (
        scope &&
        (managed.info.projectRoot !== scope.root ||
          managed.info.projectGeneration !== scope.generation)
      ) {
        continue;
      }
      const docPath = managed.info.docPath;
      if (!docPath || managed.info.orphanedDocPath) continue;
      const removed =
        (removedFiles.has(docPath) && !restored.has(docPath)) ||
        removedDirs.some(
          (dir) =>
            (docPath === dir || docPath.startsWith(`${dir}/`)) &&
            !restoredPaths.some(
              (restoredPath) =>
                docPath === restoredPath || docPath.startsWith(`${restoredPath}/`),
            ),
        );
      if (!removed) continue;

      managed.info.docPath = null;
      managed.info.workspacePath = this.fallbackWorkspaceForRemoval(managed.info.workspacePath, removedDirs);
      managed.info.orphanedDocPath = docPath;
      this.emitStateChanged(managed, {
        docPath: null,
        workspacePath: managed.info.workspacePath,
        orphanedDocPath: docPath,
      });
    }
  }

  private fallbackWorkspaceForRemoval(
    workspacePath: string | null,
    removedDirs: readonly string[],
  ): string {
    const candidate = workspacePath ?? DEFAULT_WORKSPACE_PATH;
    return removedDirs.some(
      (dir) => candidate === dir || candidate.startsWith(`${dir}/`),
    )
      ? DEFAULT_WORKSPACE_PATH
      : candidate;
  }

  shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shutdownPromise = Promise.all(
      [...this.sessions.values()].map((managed) => this.destroySession(managed, 'app-quit')),
    ).then(() => undefined);
    return this.shutdownPromise;
  }

  /** Drain one committed project without retiring this per-window manager. */
  async closeProject(scope: ProjectScope): Promise<void> {
    const matching = [...this.sessions.values()].filter(
      (managed) =>
        managed.info.projectRoot === scope.root &&
        managed.info.projectGeneration === scope.generation,
    );
    const results = await Promise.allSettled(
      matching.map((managed) => this.destroySession(managed, 'project-switched')),
    );
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        logger.warn(
          'session',
          `project drain failed sid=${matching[index]?.info.id ?? 'unknown'}`,
          result.reason,
        );
      }
    });
  }

  list(): TerminalSessionInfo[] {
    return [...this.sessions.values()].map((m) => ({ ...m.info }));
  }

  busyCount(): number {
    return [...this.sessions.values()].filter((managed) => managed.info.state !== 'exited').length;
  }

  get(sessionId: string): TerminalSessionInfo | null {
    const m = this.sessions.get(sessionId);
    return m ? { ...m.info } : null;
  }

  /**
   * Write input. Enter closes the input-quiet window (real output right
   * after a submit must light up instantly); other keys extend it.
   */
  sendInput(
    sessionId: string,
    base64Data: string,
  ): { accepted: boolean; reason?: 'session-not-found' | 'session-closing' | 'pty-exited' | 'pty-write-failed' } {
    const managed = this.sessions.get(sessionId);
    if (!managed) return { accepted: false, reason: 'session-not-found' };
    if (managed.info.closing) return { accepted: false, reason: 'session-closing' };
    if (!managed.pty || managed.processState !== 'running') {
      return { accepted: false, reason: 'pty-exited' };
    }
    const bytes = Buffer.from(base64Data, 'base64');
    managed.activity.noteInput(bytes.toString('utf8'));
    try {
      managed.pty.write(bytes);
    } catch (err) {
      // ConPTY half-closed race: surface instead of silently failing keys.
      logger.warn('session', `pty.write failed sid=${sessionId}`, err);
      return { accepted: false, reason: 'pty-write-failed' };
    }
    return { accepted: true };
  }

  /** Resize from a real renderer layout change. */
  resize(
    sessionId: string,
    cols: number,
    rows: number,
  ): { accepted: boolean; reason?: 'session-not-found' | 'session-closing' | 'pty-exited' | 'invalid-dimensions' } {
    const managed = this.sessions.get(sessionId);
    if (!managed) return { accepted: false, reason: 'session-not-found' };
    if (managed.info.closing) return { accepted: false, reason: 'session-closing' };
    if (!managed.pty || managed.processState !== 'running') {
      return { accepted: false, reason: 'pty-exited' };
    }
    const dims = validateDimensions(cols, rows);
    managed.activity.noteResize();
    if (dims.cols === managed.info.cols && dims.rows === managed.info.rows) {
      return { accepted: true };
    }
    try {
      this.applyDimensions(managed, dims.cols, dims.rows, true);
    } catch (err) {
      logger.warn('session', `resize ignored sid=${sessionId} ${dims.cols}x${dims.rows}`, err);
      return { accepted: false, reason: 'invalid-dimensions' };
    }
    return { accepted: true };
  }

  /**
   * Full-state replay for remounts (CURSOR-1 architecture): serialize the
   * headless mirror — a state rebuild, not a byte-ring replay, so DEC modes
   * and alt-buffer survive no matter how much output has scrolled by.
   *
   * Ordering: flush pending emit → freeze replayLastSeq → drain the headless
   * parser (a zero-length write is xterm's official fence) → serialize. Bytes
   * arriving after the boundary go through the normal 8ms batch and the
   * renderer filters seq > replayLastSeq — no loss, no double-write.
   *
   * The fence MUST be a Uint8Array(0), not write('', cb): an empty string is
   * falsy, so if a headless resize() lands while the fence sits in the write
   * queue, WriteBuffer.flushSync()'s `while (chunk = shift())` loop treats ''
   * as the end-of-queue sentinel — it drops the chunk AND its callback without
   * calling it. The fence promise then never resolves and this IPC reply hangs
   * until the renderer's 5s failsafe: the "切终端卡几秒" heisenbug
   * (持久-2026-06-25). A Uint8Array(0) is a truthy object that flushSync
   * processes (and calls back) normally; REPLAY_FENCE_CAP_MS is the belt to
   * its suspenders.
   */
  async prepareReplay(
    sessionId: string,
    cols: number,
    rows: number,
    attachmentId?: string,
    preserveSize = false,
  ): Promise<SessionReplaySnapshot> {
    const record = this.sessions.get(sessionId);
    const requestedAt = performance.now();
    const isCurrent = (): boolean => attachmentId === undefined || (
      record !== undefined && this.sessions.get(sessionId) === record && record.outputAttachmentId === attachmentId
    );
    const assertCurrent = (): void => {
      // Unattached internal checkpoints (diagnostics/tests) keep their existing
      // semantics. Renderer requests belong to exactly one mounted view.
      if (!isCurrent()) throw new TerminalSessionError('ReplayAttachmentExpired', 'Terminal replay attachment is no longer current');
    };
    record?.recorder.record('replay-requested', { cols, rows, attachmentId: attachmentId ?? null });
    return this.replayCoordinator.run(sessionId, async () => {
      try {
        assertCurrent();
        record?.recorder.record('replay-started', { cols, rows, queueMs: performance.now() - requestedAt });
        const keepGrid = preserveSize || (attachmentId !== undefined && !isUsableTerminalViewport(cols, rows));
        const replay = await this.prepareReplayNow(sessionId, cols, rows, assertCurrent, keepGrid);
        assertCurrent();
        record?.recorder.record('replay-completed', {
          lastSeq: replay.lastSeq,
          bytes: Buffer.byteLength(replay.data, 'base64'),
          elapsedMs: performance.now() - requestedAt,
        });
        return replay;
      } catch (error) {
        record?.recorder.record(isCurrent() ? 'replay-failed' : 'replay-abandoned', {
          elapsedMs: performance.now() - requestedAt,
        });
        throw error;
      }
    });
  }

  private async prepareReplayNow(
    sessionId: string,
    cols: number,
    rows: number,
    assertCurrent: () => void,
    preserveSize: boolean,
  ): Promise<SessionReplaySnapshot> {
    const managed = this.sessions.get(sessionId);
    if (!managed) {
      const dims = validateDimensions(cols, rows);
      return { data: '', lastSeq: -1, ...dims };
    }
    const mirror = managed.mirror;

    managed.activity.noteResize();
    // An unparsed DECSET/DECRST 1049 can change whether ConPTY needs a nudge.
    if (managed.pty && mirror.diagnostics.pendingBytes > 0) {
      const drained = await mirror.fence(REPLAY_FENCE_CAP_MS);
      assertCurrent();
      if (!drained) throw new Error('Terminal mirror timed out before replay resize');
    }
    const altBufferActive = mirror.activeBufferType === 'alternate';
    const dims = preserveSize ? { cols: managed.info.cols, rows: managed.info.rows } : validateDimensions(cols, rows);
    if (managed.pty && altBufferActive) {
      const redrawDeadline = Date.now() + REPLAY_REDRAW_CAP_MS;
      managed.activity.suppressResizeOutputUntil(redrawDeadline + RESIZE_QUIET_MS);
      const unchanged = dims.cols === managed.info.cols && dims.rows === managed.info.rows;

      if (unchanged) {
        // ConPTY ignores a same-size resize. Give the TUI enough time to see a
        // one-row nudge before restoring the requested size; doing both calls
        // synchronously lets ConPTY coalesce them into no notification at all.
        const nudgeRows = dims.rows > 5 ? dims.rows - 1 : dims.rows + 1;
        await this.resizeAndWaitForOutput(
          managed,
          dims.cols,
          nudgeRows,
          false,
          REPLAY_NUDGE_QUIET_MS,
          Math.min(REPLAY_NUDGE_CAP_MS, Math.max(1, redrawDeadline - Date.now())),
        );
      }

      const targetResult = await this.resizeAndWaitForOutput(
        managed,
        dims.cols,
        dims.rows,
        true,
        REPLAY_REDRAW_QUIET_MS,
        Math.max(1, redrawDeadline - Date.now()),
      );
      if (targetResult.capped) {
        logger.warn(
          'session',
          `replay redraw capped sid=${sessionId} ${dims.cols}x${dims.rows} ` +
            `output=${targetResult.sawOutput} elapsed=${targetResult.elapsedMs}ms`,
        );
      }
    } else if (!preserveSize) {
      // Normal buffers can be reflowed authoritatively by xterm itself. Exited
      // sessions also have no process left to redraw, so only resize the mirror.
      this.applyDimensions(managed, dims.cols, dims.rows, true);
    }

    // Finish both halves of a ConPTY size nudge before abandoning a replay.
    // Leaving the PTY at the temporary size would break the next attachment.
    assertCurrent();
    managed.output.flush();
    // Serialize inside the parser callback, before later writes are parsed.
    // The sequence and parser tail describe this exact checkpoint.
    const replayLastSeq = managed.output.replayBoundarySeq;
    const snapshot = await mirror.snapshot(SCROLLBACK_LINES, REPLAY_FENCE_CAP_MS, assertCurrent);
    assertCurrent();
    const data = Buffer.from(snapshot.data, 'utf8').toString('base64');

    return {
      data,
      lastSeq: replayLastSeq,
      parserTail: snapshot.parserTail,
      continuationState: snapshot.continuationState,
      cols: dims.cols,
      rows: dims.rows,
    };
  }

  private applyDimensions(
    managed: SessionRecord,
    cols: number,
    rows: number,
    updateInfo: boolean,
  ): void {
    managed.pty?.resize(cols, rows);
    try {
      managed.mirror.resize(cols, rows);
    } catch {
      /* headless resize must never block the real one */
    }
    if (updateInfo) {
      managed.info.cols = cols;
      managed.info.rows = rows;
    }
  }

  private async resizeAndWaitForOutput(
    managed: SessionRecord,
    cols: number,
    rows: number,
    updateInfo: boolean,
    quietMs: number,
    capMs: number,
  ): Promise<OutputQuietResult> {
    if (!managed.pty) {
      this.applyDimensions(managed, cols, rows, updateInfo);
      return { sawOutput: false, capped: false, elapsedMs: 0 };
    }

    const waiter = this.createOutputQuietWaiter(
      managed.info.id,
      managed.output.nextSeq,
      quietMs,
      capMs,
    );
    try {
      this.applyDimensions(managed, cols, rows, updateInfo);
    } catch (err) {
      waiter.cancel();
      throw err;
    }
    return waiter.promise;
  }

  private createOutputQuietWaiter(
    sessionId: string,
    minSeq: number,
    quietMs: number,
    capMs: number,
  ): OutputQuietWaiter {
    const startedAt = Date.now();
    let settle: (capped: boolean) => void = () => undefined;
    const promise = new Promise<OutputQuietResult>((resolve) => {
      let settled = false;
      let sawOutput = false;
      let quietTimer: ReturnType<typeof setTimeout> | null = null;
      let capTimer: ReturnType<typeof setTimeout> | null = null;
      const onOutput = (payload: SessionOutputPayload): void => {
        if (payload.sessionId !== sessionId || payload.seq < minSeq) return;
        sawOutput = true;
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = setTimeout(() => settle(false), quietMs);
      };

      settle = (capped: boolean): void => {
        if (settled) return;
        settled = true;
        if (quietTimer) clearTimeout(quietTimer);
        if (capTimer) clearTimeout(capTimer);
        this.off('sessionOutput', onOutput);
        resolve({ sawOutput, capped, elapsedMs: Date.now() - startedAt });
      };

      this.on('sessionOutput', onOutput);
      capTimer = setTimeout(() => settle(true), Math.max(1, capMs));
    });

    return { promise, cancel: () => settle(true) };
  }

  // ──────────────────────────────────────────────────────────────────
  // Internal: PTY data → batch → state machine
  // ──────────────────────────────────────────────────────────────────

  private handlePtyData(managed: SessionRecord, data: string): void {
    // ConPTY can emit one final onData after teardown started.
    if (
      !this.sessions.has(managed.info.id) ||
      !managed.pty ||
      managed.processState !== 'running'
    ) {
      return;
    }
    const bytes = Buffer.from(data, 'utf8');
    if (bytes.length === 0) {
      managed.activity.noteOutput();
      return;
    }

    managed.output.enqueue(bytes);

    // Feed the headless mirror (async parse; replay paths drain first).
    managed.mirror.write(data);

    // State machine: bytes mean active — unless a quiet window says these
    // bytes are echo/banner/reflow, in which case the state stays put
    // (scrollback and renderer output are unaffected either way).
    managed.activity.noteOutput();
  }

  private flushPendingEmitBeforeLifecycleChange(managed: SessionRecord): void {
    managed.output.flush();
  }

  private handlePtyExit(managed: SessionRecord, exitCode: number, signal: number | undefined): void {
    if (!this.sessions.has(managed.info.id)) return;
    if (managed.processState === 'exited' || managed.processState === 'disposed') return;

    // Causal order for the renderer: last output → exited, never reversed.
    this.flushPendingEmitBeforeLifecycleChange(managed);

    const payload: SessionExitedPayload = {
      scope: this.scopeOf(managed),
      sessionId: managed.info.id,
      exitCode,
      ...(typeof signal === 'number' ? { signal } : {}),
    };
    this.emit('sessionExited', payload);

    managed.info.state = 'exited';
    managed.processState = reduceTerminalProcess(managed.processState, { type: 'EXITED' });
    managed.info.exitCode = exitCode;
    managed.info.exitedAt = Date.now();
    logger.info('session', 'exited ' + JSON.stringify({ windowId: this.windowId, ...payload }));
    managed.recorder.record('exited', { exitCode, signal: signal ?? null });
    managed.activity.dispose();
    managed.pty = null;

    // The program is gone: live records die with it, settled results survive
    // (OSC 7501 lifetime rule). The same emit carries the patch so the renderer
    // never sees "exited" with a stale working/blocked dot.
    managed.programStatusTracker?.dropLive();
    this.emitStateChanged(managed, {
      state: 'exited',
      exitCode,
      exitedAt: managed.info.exitedAt,
      pid: -1,
      ...(managed.programStatusTracker
        ? { programStatus: managed.programStatusTracker.snapshot() }
        : {}),
    });
  }

  private destroySession(
    managed: SessionRecord,
    reason: SessionDestroyedPayload['reason'],
  ): Promise<void> {
    const sid = managed.info.id;
    if (!this.sessions.has(sid)) return Promise.resolve();
    if (managed.closePromise) return managed.closePromise;

    managed.processState = reduceTerminalProcess(managed.processState, { type: 'CLOSE' });
    this.emitStateChanged(managed, { closing: true });
    managed.recorder.record('closing', { reason });
    logger.info('session', 'closing ' + JSON.stringify({
      windowId: this.windowId, sessionId: sid, scope: this.scopeOf(managed), reason,
    }));
    managed.closePromise = this.destroySessionNow(managed, reason);
    return managed.closePromise;
  }

  attachOutput(sessionId: string, attachmentId: string): boolean {
    const target = this.sessions.get(sessionId);
    if (!target) return false;
    for (const record of this.sessions.values()) {
      if (record === target) continue;
      record.outputAttachmentId = null;
      record.output.setDeliveryEnabled(false);
    }
    target.outputAttachmentId = attachmentId;
    target.output.setDeliveryEnabled(true);
    target.recorder.record('renderer-attached', { attachmentId });
    return true;
  }

  detachOutput(attachmentId: string): void {
    for (const record of this.sessions.values()) {
      if (record.outputAttachmentId !== attachmentId) continue;
      record.outputAttachmentId = null;
      record.output.setDeliveryEnabled(false);
      record.recorder.record('renderer-detached', { attachmentId });
      return;
    }
  }

  /** Retire a renderer document without discarding the sessions or mirrors. */
  detachAllOutputs(): void {
    for (const record of this.sessions.values()) {
      record.outputAttachmentId = null;
      record.output.setDeliveryEnabled(false);
      record.recorder.record('renderer-detached');
    }
  }

  acknowledgeOutput(sessionId: string, attachmentId: string, seq: number): void {
    const record = this.sessions.get(sessionId);
    if (!record || record.outputAttachmentId !== attachmentId) return;
    record.output.acknowledge(seq);
  }

  diagnostics(): Array<{
    sessionId: string;
    state: TerminalSessionInfo['state'];
    processState: SessionRecord['processState'];
    output: TerminalOutputPump['diagnostics'];
    mirror: TerminalMirror['diagnostics'];
    flow: TerminalFlowController['snapshot'];
    events: ReturnType<TerminalFlightRecorder['snapshot']>;
  }> {
    return [...this.sessions.values()].map((record) => ({
      sessionId: record.info.id,
      state: record.info.state,
      processState: record.processState,
      output: record.output.diagnostics,
      mirror: record.mirror.diagnostics,
      flow: record.flow.snapshot,
      events: record.recorder.snapshot(),
    }));
  }

  private stopPty(managed: SessionRecord, timeoutMs = this.ptyExitWaitMs): Promise<boolean> {
    // Manual close and a toolbar restart can race. Issue a single close.
    return managed.stopPromise ??= this.stopPtyNow(managed, timeoutMs);
  }

  private async stopPtyNow(managed: SessionRecord, timeoutMs: number): Promise<boolean> {
    const sid = managed.info.id;
    const pty = managed.pty;
    if (pty) {
      const exited = this.waitForPtyExit(pty, timeoutMs);
      let requestFailed = false;
      if (!this.platform.capabilities.supportsConpty && this.platform.processTree) {
        try {
          // Preserve the existing non-ConPTY process-group cleanup.
          await this.platform.processTree.kill(managed.info.pid);
        } catch (err) {
          logger.warn('session', `process-tree kill failed sid=${sid} pid=${managed.info.pid}`, err);
        }
      }
      try {
        // With useConptyDll, node-pty closes ConPTY and sends CTRL_CLOSE_EVENT
        // to attached clients, matching Windows Terminal's close action.
        // Do not preempt that notification with taskkill /F or inject Ctrl+C.
        pty.kill();
      } catch (err) {
        logger.warn('session', `kill failed sid=${sid}`, err);
        requestFailed = true;
      }
      const confirmed = await exited.promise;
      // Retry only failed requests. A slow ConPTY close must not be issued twice.
      if (!confirmed && requestFailed) delete managed.stopPromise;
      if (!confirmed) {
        logger.warn('session', `pty exit timed out sid=${sid} pid=${managed.info.pid}`);
      }
      exited.dispose();
      return confirmed;
    }
    return true;
  }

  private async destroySessionNow(
    managed: SessionRecord,
    reason: SessionDestroyedPayload['reason'],
  ): Promise<void> {
    const sid = managed.info.id;
    this.flushPendingEmitBeforeLifecycleChange(managed);
    managed.activity.dispose();
    if (managed.pty) await this.stopPty(managed);

    for (const d of managed.disposables) {
      try {
        d.dispose();
      } catch {
        /* ignore */
      }
    }
    managed.disposables = [];
    managed.pty = null;
    managed.output.dispose({ flush: false });
    try {
      managed.mirror.dispose();
    } catch {
      /* ignore */
    }
    managed.processState = reduceTerminalProcess(managed.processState, { type: 'DISPOSE' });
    managed.recorder.record('disposed');
    this.sessions.delete(sid);
    const event: SessionDestroyedPayload = {
      revision: ++this.revision, destroyedAt: Date.now(), scope: this.scopeOf(managed), sessionId: sid, reason,
    };
    this.recentClosures.set(sid, event);
    if (this.recentClosures.size > 128) this.recentClosures.delete(this.recentClosures.keys().next().value!);
    logger.info('session', 'destroyed ' + JSON.stringify({ windowId: this.windowId, ...event }));
    this.emit('sessionDestroyed', event);
  }

  private waitForPtyExit(pty: IPty, timeoutMs: number): { promise: Promise<boolean>; dispose: () => void } {
    let disposable: IDisposable | null = null;
    let timer: NodeJS.Timeout | null = null;
    let settled = false;
    let resolvePromise: (exited: boolean) => void = () => {};
    const promise = new Promise<boolean>((resolve) => {
      resolvePromise = resolve;
    });
    const settle = (exited: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      timer = null;
      resolvePromise(exited);
    };
    disposable = pty.onExit(() => settle(true));
    timer = setTimeout(() => settle(false), timeoutMs);
    return {
      promise,
      dispose: () => {
        if (timer) clearTimeout(timer);
        timer = null;
        disposable?.dispose();
        disposable = null;
      },
    };
  }

  /**
   * OSC 0/2 title event → update info.terminalTitle and broadcast.
   *
   * Sanitize (strip control / bidi chars, collapse spaces, cap length), then
   * drop "startup garbage" titles — ConPTY translates a shell's initial
   * SetConsoleTitle(exe path) into an OSC 0, and Git Bash re-sends its
   * `MINGW64:<cwd>` PS1 prefix every prompt; neither is a useful title. Real
   * CLI titles (vim …, ✻ Claude …) are verb-leading and pass the guard
   * (Marina TIT-1). De-dupe so an unchanged title never broadcasts.
   */
  private handleTitle(managed: SessionRecord, rawTitle: string): void {
    if (managed.processState !== 'running') return;
    const cleaned = sanitizeTerminalTitle(rawTitle);
    if (!cleaned) return;
    if (looksLikeShellStartupGarbage(cleaned)) return;
    if (cleaned === managed.info.terminalTitle) return;
    managed.info.terminalTitle = cleaned;
    this.emitStateChanged(managed, { terminalTitle: cleaned });
  }

  /**
   * One OSC 7501 payload. The probe is answered so the program starts
   * reporting; reports replace records whole and are published only when the
   * shown record actually changes.
   */
  private handleProgramStatus(
    managed: SessionRecord,
    tracker: ProgramStatusTracker,
    data: string,
  ): boolean {
    const message = parseProgramStatusPayload(data);
    if (message.type === 'query') {
      if (managed.processState === 'running' && managed.pty) {
        try {
          managed.pty.write(programStatusReply());
          managed.recorder.record('protocol-reply', { count: 1 });
        } catch (error) {
          logger.warn('session', `program status reply failed sid=${managed.info.id}`, error);
        }
      }
      return true;
    }
    if (message.type === 'invalid') return true;
    tracker.apply(message);
    this.publishProgramStatus(managed, tracker);
    return true;
  }

  /** OSC 133 A = a new shell prompt: live records die with the command. */
  private handlePromptMark(
    managed: SessionRecord,
    tracker: ProgramStatusTracker,
    data: string,
  ): boolean {
    if (data.startsWith('A')) {
      tracker.dropLive();
      this.publishProgramStatus(managed, tracker);
    }
    // Not ours: other OSC 133 consumers keep seeing the mark.
    return false;
  }

  private publishProgramStatus(managed: SessionRecord, tracker: ProgramStatusTracker): void {
    const next = tracker.snapshot();
    const previous = managed.info.programStatus ?? null;
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    this.emitStateChanged(managed, { programStatus: next });
  }

  private emitStateChanged(managed: SessionRecord, patch: Partial<TerminalSessionInfo>): void {
    const revision = ++this.revision;
    Object.assign(managed.info, patch, { revision });
    const payload: SessionStateChangedPayload = {
      revision,
      scope: this.scopeOf(managed),
      sessionId: managed.info.id,
      patch,
    };
    this.emit('sessionStateChanged', payload);
  }

  private scopeOf(managed: SessionRecord): ProjectScope {
    return {
      root: managed.info.projectRoot,
      generation: managed.info.projectGeneration,
    };
  }
}

export { looksLikeShellStartupGarbage } from './terminal/terminal-title';
