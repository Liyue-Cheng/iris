import type { IrisAgentSessionInfo, ProgramStatusSnapshot, TerminalSessionInfo } from '@shared/types';
import { agentActivityState } from './agent-session-state';
import { useSessions } from '@renderer/stores/session-store';
import { useIrisAgentSessions } from '@renderer/stores/iris-agent-store';
import { DEFAULT_WORKSPACE_PATH } from '@shared/layout';
import { translate } from '@renderer/i18n';

export type SessionKind = 'terminal' | 'iris-agent';
export type SessionKey = `${SessionKind}:${string}`;

export type SessionAnchor =
  | { kind: 'document'; path: string }
  | { kind: 'workspace'; path: string };
export type SessionActivity = 'active' | 'idle' | 'exited';

/**
 * What the status indicator paints. Dots for the activity states, a small
 * check for a finished result, nothing for an exited terminal. `blocked` and
 * `idle` share the gold dot for now — they are not told apart visually.
 */
export type SessionBadge = 'working' | 'blocked' | 'error' | 'done' | 'idle';

const BADGE_RANK: Record<SessionBadge, number> = {
  blocked: 4,
  error: 3,
  working: 2,
  done: 1,
  idle: 0,
};

export interface SessionProjection {
  key: SessionKey;
  kind: SessionKind;
  id: string;
  anchor: SessionAnchor;
  title: string;
  subtitle: string;
  indicator: SessionActivity;
  /** OSC 7501 record shown for this terminal, null when it never reported. */
  programStatus: ProgramStatusSnapshot | null;
  /** The dot this session contributes; null means "draw nothing". */
  badge: SessionBadge | null;
  busy: boolean;
  createdAt: number;
  updatedAt: number;
  /** Original document path when the session was moved to a hub after an
   * external deletion. */
  orphanedDocPath?: string;
  capabilities: {
    close: boolean;
    select: boolean;
  };
}

export function terminalSessionKey(id: string): SessionKey {
  return `terminal:${id}`;
}

export function irisAgentSessionKey(id: string): SessionKey {
  return `iris-agent:${id}`;
}

export function sessionProjectionAnchorKey(anchor: SessionAnchor): string {
  return anchor.kind === 'document' ? anchor.path : `ws:${anchor.path}`;
}

export function terminalSessionProjection(session: TerminalSessionInfo): SessionProjection {
  const anchor: SessionAnchor = session.docPath !== null
    ? { kind: 'document', path: session.docPath }
    : { kind: 'workspace', path: session.workspacePath ?? DEFAULT_WORKSPACE_PATH };
  const programStatus = session.programStatus ?? null;
  return {
    key: terminalSessionKey(session.id),
    kind: 'terminal',
    id: session.id,
    anchor,
    title: session.restarting ? translate('projectSettings.stopping') : session.terminalTitle ?? session.displayName,
    subtitle: session.displayName,
    indicator: session.state,
    programStatus,
    badge: badgeForTerminal(programStatus, session.state),
    busy: session.state === 'active',
    createdAt: session.toolbarPositionAt ?? session.createdAt,
    updatedAt: session.exitedAt ?? session.createdAt,
    ...(session.orphanedDocPath ? { orphanedDocPath: session.orphanedDocPath } : {}),
    capabilities: { close: true, select: true },
  };
}

/**
 * A reported record outranks the output heuristic for that terminal. Without a
 * record, only `active` output draws a dot — `idle` and `exited` are quiet.
 */
function badgeForTerminal(
  programStatus: ProgramStatusSnapshot | null,
  state: SessionActivity,
): SessionBadge | null {
  if (programStatus) {
    switch (programStatus.state) {
      case 'working':
        return 'working';
      case 'blocked':
        return 'blocked';
      case 'error':
        return 'error';
      case 'done':
        return 'done';
      case 'idle':
        return 'idle';
    }
  }
  // No record: the old output heuristic — idle shows the same gold dot.
  if (state === 'active') return 'working';
  return state === 'idle' ? 'idle' : null;
}

export function irisAgentSessionProjection(session: IrisAgentSessionInfo): SessionProjection {
  const anchor: SessionAnchor = session.anchor.kind === 'document'
    ? { kind: 'document', path: session.anchor.path }
    : { kind: 'workspace', path: session.anchor.path };
  const indicator = agentActivityState(session.state);
  return {
    key: irisAgentSessionKey(session.id),
    kind: 'iris-agent',
    id: session.id,
    anchor,
    title: session.displayName,
    subtitle: 'Iris Agent',
    indicator,
    programStatus: null,
    badge: indicator === 'active' ? 'working' : indicator === 'idle' ? 'idle' : null,
    busy: indicator === 'active',
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    capabilities: { close: true, select: true },
  };
}

export function projectSessions(
  terminals: readonly TerminalSessionInfo[],
  agents: readonly IrisAgentSessionInfo[],
): SessionProjection[] {
  return [
    ...terminals.map(terminalSessionProjection),
    ...agents.map(irisAgentSessionProjection),
  ].sort((a, b) => a.createdAt - b.createdAt);
}

/** React-facing read model shared by every session-aware surface. */
export function useSessionProjections(anchorKey?: string): SessionProjection[] {
  const projections = useSessionProjectionState().projections;
  return anchorKey === undefined
    ? projections
    : projections.filter((session) => sessionProjectionAnchorKey(session.anchor) === anchorKey);
}

/** Combined read model plus domain records needed by the selected renderer. */
export function useSessionProjectionState(): {
  projections: SessionProjection[];
  terminalSessions: readonly TerminalSessionInfo[];
  agentSessions: readonly IrisAgentSessionInfo[];
} {
  const { sessions: terminals } = useSessions();
  const { sessions: agents } = useIrisAgentSessions();
  return {
    projections: projectSessions(terminals, agents),
    terminalSessions: terminals,
    agentSessions: agents,
  };
}

/**
 * The dot a document shows for the terminals anchored to it.
 *
 * Takeover rule: once any terminal on the document has reported a record, the
 * output heuristic is no longer consulted for that document — a busy shell
 * beside an idle agent must not paint the row blue. With no record at all the
 * old heuristic still applies, so a silent or broken reporter degrades to the
 * previous behavior instead of leaving the row blank.
 */
export function aggregateSessionBadge(
  sessions: readonly SessionProjection[],
  anchorKey: string,
): SessionBadge | null {
  const anchored = sessions.filter(
    (session) => sessionProjectionAnchorKey(session.anchor) === anchorKey,
  );
  const reported = anchored.filter((session) => session.programStatus !== null);
  const candidates = reported.length > 0 ? reported : anchored;
  let best: SessionBadge | null = null;
  for (const session of candidates) {
    if (session.badge === null) continue;
    if (best === null || BADGE_RANK[session.badge] > BADGE_RANK[best]) best = session.badge;
  }
  return best;
}
