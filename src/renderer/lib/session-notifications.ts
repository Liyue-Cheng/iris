/**
 * Session transition detector for desktop notifications.
 *
 * Only explicit status signals count:
 * - terminals: OSC 7501 records (`blocked`, `error`, `done`). A terminal that
 *   never reported has no record and never notifies — the output-silence
 *   heuristic is deliberately not a source;
 * - Iris Agent: its runtime state (a finished turn, a non-user pause) and a
 *   new terminal-supervision alert.
 *
 * The first sighting of a session is a baseline, never an event: a reload or
 * project switch must not replay old news.
 */
import type {
  DesktopNotificationReason,
  IrisAgentSessionInfo,
  ProgramStatusKind,
  TerminalSessionInfo,
} from '@shared/types';
import {
  irisAgentSessionKey,
  terminalSessionKey,
  type SessionAnchor,
  type SessionKey,
} from './session-projection';
import { DEFAULT_WORKSPACE_PATH } from '@shared/layout';

type Phase = 'working' | 'blocked' | 'error' | 'done' | 'quiet';

interface Observed {
  phase: Phase;
  /** When the current stretch of work started (ms), if it was observed. */
  workingSince?: number | undefined;
  /** The user asked the Agent to stop during this stretch of work. */
  stopping?: boolean;
  /** Agent: a supervision alert is already showing. */
  alert?: boolean;
}

export interface SessionNotificationEvent {
  reason: DesktopNotificationReason;
  key: SessionKey;
  kind: 'terminal' | 'iris-agent';
  sessionId: string;
  anchor: SessionAnchor;
  /** Launcher label or Agent name. */
  sessionName: string;
  /** `attention` from OSC 7501: what the program waits for. */
  blockedKind?: ProgramStatusKind;
  /** Agent `attention`: an authentication pause, as opposed to supervision. */
  agentAttention?: 'auth' | 'supervision';
  /** One line of detail from the program or the Agent. */
  detail?: string;
  durationMs?: number;
}

export class SessionTransitionTracker {
  private readonly observed = new Map<SessionKey, Observed>();

  observe(
    terminals: readonly TerminalSessionInfo[],
    agents: readonly IrisAgentSessionInfo[],
    now: number = Date.now(),
  ): SessionNotificationEvent[] {
    const events: SessionNotificationEvent[] = [];
    const seen = new Set<SessionKey>();
    for (const terminal of terminals) {
      const key = terminalSessionKey(terminal.id);
      seen.add(key);
      const event = this.observeTerminal(key, terminal, now);
      if (event) events.push(event);
    }
    for (const agent of agents) {
      if (agent.closedAt !== undefined) continue;
      const key = irisAgentSessionKey(agent.id);
      seen.add(key);
      events.push(...this.observeAgent(key, agent, now));
    }
    for (const key of this.observed.keys()) {
      if (!seen.has(key)) this.observed.delete(key);
    }
    return events;
  }

  private observeTerminal(
    key: SessionKey,
    session: TerminalSessionInfo,
    now: number,
  ): SessionNotificationEvent | null {
    const status = session.programStatus ?? null;
    const phase: Phase = !status || status.state === 'idle' ? 'quiet' : status.state;
    const at = status?.updatedAt ?? now;
    const previous = this.observed.get(key);
    const next: Observed = { phase };
    if (phase === 'working' || phase === 'blocked') {
      const continuing = previous?.phase === 'working' || previous?.phase === 'blocked';
      next.workingSince = continuing ? previous?.workingSince : previous ? at : undefined;
    }
    this.observed.set(key, next);
    if (!previous || previous.phase === phase) return null;

    const base = {
      key,
      kind: 'terminal' as const,
      sessionId: session.id,
      anchor: terminalAnchor(session),
      sessionName: session.displayName,
      ...(status?.msg ? { detail: status.msg } : {}),
    };
    if (phase === 'blocked') {
      return { ...base, reason: 'attention', ...(status?.kind ? { blockedKind: status.kind } : {}) };
    }
    if (phase === 'error') return { ...base, reason: 'error' };
    if (phase === 'done') {
      const since = previous.phase === 'working' || previous.phase === 'blocked'
        ? previous.workingSince
        : undefined;
      return { ...base, reason: 'done', ...(since !== undefined ? { durationMs: Math.max(0, at - since) } : {}) };
    }
    return null;
  }

  private observeAgent(
    key: SessionKey,
    session: IrisAgentSessionInfo,
    now: number,
  ): SessionNotificationEvent[] {
    const active = isAgentActive(session.state);
    const phase: Phase = active ? 'working' : session.state === 'paused' ? pausedPhase(session) : 'quiet';
    const at = session.updatedAt ?? now;
    const previous = this.observed.get(key);
    const alert = session.supervisionAlert !== undefined;
    const next: Observed = { phase, alert };
    if (phase === 'working') {
      const continuing = previous?.phase === 'working';
      next.workingSince = continuing ? previous?.workingSince : previous ? at : undefined;
      next.stopping = (continuing && previous?.stopping === true) || session.state === 'stopping';
    }
    this.observed.set(key, next);
    if (!previous) return [];

    const base = {
      key,
      kind: 'iris-agent' as const,
      sessionId: session.id,
      anchor: agentAnchor(session),
      sessionName: session.displayName,
    };
    const events: SessionNotificationEvent[] = [];
    if (alert && !previous.alert) {
      events.push({
        ...base,
        reason: 'attention',
        agentAttention: 'supervision',
        ...(session.supervisionAlert?.evidence ? { detail: session.supervisionAlert.evidence } : {}),
      });
    }
    if (previous.phase === phase) return events;
    if (phase === 'blocked') {
      events.push({ ...base, reason: 'attention', agentAttention: 'auth', ...pauseDetail(session) });
    } else if (phase === 'error') {
      events.push({ ...base, reason: 'error', ...pauseDetail(session) });
    } else if (
      phase === 'quiet' && session.state !== 'paused' &&
      previous.phase === 'working' && !previous.stopping
    ) {
      events.push({
        ...base,
        reason: 'done',
        ...(previous.workingSince !== undefined ? { durationMs: Math.max(0, at - previous.workingSince) } : {}),
      });
    }
    return events;
  }
}

function isAgentActive(state: IrisAgentSessionInfo['state']): boolean {
  return state === 'starting' || state === 'running' || state === 'waiting-tool' ||
    state === 'retry-wait' || state === 'stopping';
}

/** A user stop or an app restart is not news; auth needs a person; the rest failed. */
function pausedPhase(session: IrisAgentSessionInfo): Phase {
  const reason = session.pause?.reason;
  if (reason === undefined || reason === 'user' || reason === 'restart') return 'quiet';
  return reason === 'auth' ? 'blocked' : 'error';
}

function pauseDetail(session: IrisAgentSessionInfo): { detail?: string } {
  return session.pause?.message ? { detail: session.pause.message } : {};
}

function terminalAnchor(session: TerminalSessionInfo): SessionAnchor {
  return session.docPath !== null
    ? { kind: 'document', path: session.docPath }
    : { kind: 'workspace', path: session.workspacePath ?? DEFAULT_WORKSPACE_PATH };
}

function agentAnchor(session: IrisAgentSessionInfo): SessionAnchor {
  return session.anchor.kind === 'document'
    ? { kind: 'document', path: session.anchor.path }
    : { kind: 'workspace', path: session.anchor.path };
}
