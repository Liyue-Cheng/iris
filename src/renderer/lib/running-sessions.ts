/**
 * Read side of the left pane's running-sessions area (issue
 * 2026-12-11-左栏下方显示所有正在运行的终端). Pure: picks the sessions worth
 * listing from the shared projections and orders them, most urgent first.
 *
 * One row per session, not per document: a document with two terminals shows
 * two rows, because state and progress are per session.
 */
import {
  RUNNING_SESSION_KINDS,
  type RunningSessionKind,
  type RunningSessionsInclude,
} from '@shared/types';
import type { SessionBadge, SessionProjection } from './session-projection';

export { RUNNING_SESSION_KINDS };
export type RunningBadge = SessionBadge;

export interface RunningSessionEntry {
  session: SessionProjection;
  /** Which setting checkbox let this session in. */
  kind: RunningSessionKind;
  /** The dot the row paints. */
  badge: RunningBadge;
  /** When the state last changed, for ranking rows that join together. */
  changedAt: number;
}

const RANK: Record<RunningBadge, number> = { blocked: 4, error: 3, working: 2, done: 1, idle: 0 };

/**
 * The category a session falls in, or null when it can never be listed.
 *
 * A terminal whose program reports its state (OSC 7501) is filed by that
 * report. One that never reported is filed by the output heuristic, under its
 * own two categories, so the user decides separately whether a guess is good
 * enough. Iris Agent sessions report through their own state machine and count
 * as reported. Exited terminals are never listed.
 */
export function runningKind(session: SessionProjection): RunningSessionKind | null {
  if (session.indicator === 'exited') return null;
  if (session.kind === 'terminal' && session.programStatus === null) {
    return session.indicator === 'active' ? 'unreportedActive' : 'unreportedIdle';
  }
  return session.badge;
}

export function selectRunningSessions(
  sessions: readonly SessionProjection[],
  include: RunningSessionsInclude,
): RunningSessionEntry[] {
  const entries: RunningSessionEntry[] = [];
  for (const session of sessions) {
    const kind = runningKind(session);
    if (kind === null || !include[kind]) continue;
    entries.push({
      session,
      kind,
      badge: kind === 'unreportedActive' ? 'working' : kind === 'unreportedIdle' ? 'idle' : kind,
      changedAt: session.programStatus?.updatedAt ?? session.updatedAt,
    });
  }
  return entries.sort(
    (a, b) =>
      RANK[b.badge] - RANK[a.badge] ||
      b.changedAt - a.changedAt ||
      a.session.createdAt - b.session.createdAt,
  );
}

/** The most urgent badge among the entries, for the collapsed header. */
export function topRunningBadge(entries: readonly RunningSessionEntry[]): RunningBadge | null {
  let best: RunningBadge | null = null;
  for (const entry of entries) {
    if (best === null || RANK[entry.badge] > RANK[best]) best = entry.badge;
  }
  return best;
}

/**
 * Row order that does not jump around.
 *
 * Two tiers: sessions that want the user (blocked, failed) on top, everything
 * else below. A row moves only when it changes tier — working ↔ idle ↔ done,
 * progress and message updates leave it where it is. A row that joins a tier (a new session, or one
 * that just started or stopped wanting the user) goes to the top of that tier: the area
 * is anchored to the bottom of the pane, so an insertion near the top shifts
 * the fewest rows on screen.
 */
export type RunningTier = 'attention' | 'running';

export interface RunningOrderItem {
  key: SessionProjection['key'];
  tier: RunningTier;
}

function tierOf(badge: RunningBadge): RunningTier {
  return badge === 'blocked' || badge === 'error' ? 'attention' : 'running';
}

/**
 * Fold the current entries into the remembered order. Deterministic and
 * idempotent: feeding the result back with the same entries returns the same
 * order, so it is safe to run on every render.
 *
 * `entries` must be the selection before any visibility filter, in
 * selectRunningSessions order — that order ranks rows joining at once, and
 * keeping hidden-or-not out of it means folding the tree never reshuffles rows.
 */
export function reconcileRunningOrder(
  previous: readonly RunningOrderItem[],
  entries: readonly RunningSessionEntry[],
): RunningOrderItem[] {
  const tiers = new Map(entries.map((entry) => [entry.session.key, tierOf(entry.badge)]));
  const kept = previous.filter((item) => tiers.get(item.key) === item.tier);
  const keptKeys = new Set(kept.map((item) => item.key));
  const joining = entries
    .filter((entry) => !keptKeys.has(entry.session.key))
    .map((entry) => ({ key: entry.session.key, tier: tierOf(entry.badge) }));
  const tier = (name: RunningTier): RunningOrderItem[] => [
    ...joining.filter((item) => item.tier === name),
    ...kept.filter((item) => item.tier === name),
  ];
  return [...tier('attention'), ...tier('running')];
}

/** Entries arranged by a reconciled order. */
export function orderRunningEntries(
  order: readonly RunningOrderItem[],
  entries: readonly RunningSessionEntry[],
): RunningSessionEntry[] {
  const byKey = new Map(entries.map((entry) => [entry.session.key, entry]));
  return order.flatMap((item) => byKey.get(item.key) ?? []);
}
