import { describe, expect, it } from 'vitest';
import {
  RUNNING_SESSION_KINDS,
  type ProgramStatusState,
  type RunningSessionKind,
  type RunningSessionsInclude,
} from '@shared/types';
import type { SessionActivity, SessionBadge, SessionProjection } from './session-projection';
import {
  orderRunningEntries,
  reconcileRunningOrder,
  selectRunningSessions,
  topRunningBadge,
} from './running-sessions';

let nextId = 0;

function session(opts: {
  kind?: SessionProjection['kind'];
  indicator?: SessionActivity;
  badge?: SessionBadge | null;
  osc?: ProgramStatusState;
  oscAt?: number;
  updatedAt?: number;
  createdAt?: number;
}): SessionProjection {
  const id = `s${++nextId}`;
  const kind = opts.kind ?? 'terminal';
  return {
    key: `${kind}:${id}`,
    kind,
    id,
    anchor: { kind: 'document', path: `.iris/default/issue/${id}.md` },
    title: id,
    subtitle: id,
    indicator: opts.indicator ?? 'idle',
    programStatus: opts.osc
      ? { state: opts.osc, updatedAt: opts.oscAt ?? 0 }
      : null,
    badge: opts.badge !== undefined ? opts.badge : (opts.osc ?? null),
    busy: opts.indicator === 'active',
    createdAt: opts.createdAt ?? 0,
    updatedAt: opts.updatedAt ?? 0,
    capabilities: { close: true, select: true },
  };
}

const ids = (entries: ReturnType<typeof selectRunningSessions>): string[] =>
  entries.map((entry) => entry.session.id);

const NONE: RunningSessionsInclude = {
  blocked: false,
  working: false,
  idle: false,
  error: false,
  done: false,
  unreportedActive: false,
  unreportedIdle: false,
};
const only = (...kinds: RunningSessionKind[]): RunningSessionsInclude => ({
  ...NONE,
  ...Object.fromEntries(kinds.map((kind) => [kind, true])),
});
const ALL = only(...RUNNING_SESSION_KINDS);

describe('selectRunningSessions', () => {
  it('files reported terminals by their reported state, one checkbox each', () => {
    const byState = {
      blocked: session({ osc: 'blocked' }),
      working: session({ osc: 'working', indicator: 'active' }),
      idle: session({ osc: 'idle' }),
      error: session({ osc: 'error' }),
      done: session({ osc: 'done' }),
    };
    const all = Object.values(byState);
    for (const [kind, expected] of Object.entries(byState)) {
      const out = selectRunningSessions(all, only(kind as RunningSessionKind));
      expect(ids(out)).toEqual([expected.id]);
      expect(out[0]?.badge).toBe(kind);
    }
  });

  it('keeps unreported terminals in their own two categories', () => {
    const reported = session({ osc: 'working', indicator: 'active' });
    const busyShell = session({ indicator: 'active', badge: 'working' });
    const quietShell = session({ indicator: 'idle', badge: 'idle' });
    const all = [reported, busyShell, quietShell];
    // Ticking "working" or "idle" does not pull in guesses.
    expect(ids(selectRunningSessions(all, only('working', 'idle')))).toEqual([reported.id]);
    const active = selectRunningSessions(all, only('unreportedActive'));
    expect(ids(active)).toEqual([busyShell.id]);
    expect(active[0]?.badge).toBe('working');
    const quiet = selectRunningSessions(all, only('unreportedIdle'));
    expect(ids(quiet)).toEqual([quietShell.id]);
    expect(quiet[0]?.badge).toBe('idle');
  });

  it('counts Iris Agent sessions as reported', () => {
    const busy = session({ kind: 'iris-agent', indicator: 'active', badge: 'working' });
    const resting = session({ kind: 'iris-agent', indicator: 'idle', badge: 'idle' });
    expect(ids(selectRunningSessions([busy, resting], only('working')))).toEqual([busy.id]);
    expect(ids(selectRunningSessions([busy, resting], only('idle')))).toEqual([resting.id]);
    expect(selectRunningSessions([busy, resting], only('unreportedActive', 'unreportedIdle'))).toEqual([]);
  });

  it('never lists exited terminals, and nothing when nothing is ticked', () => {
    const exited = session({ osc: 'working', indicator: 'exited' });
    const exitedShell = session({ indicator: 'exited', badge: null });
    expect(selectRunningSessions([exited, exitedShell], ALL)).toEqual([]);
    expect(selectRunningSessions([session({ osc: 'working' })], NONE)).toEqual([]);
  });

  it('ranks by urgency, newest change first within a state', () => {
    const idle = session({ osc: 'idle', oscAt: 50 });
    const olderWorking = session({ osc: 'working', oscAt: 10 });
    const newerWorking = session({ osc: 'working', oscAt: 20 });
    const blocked = session({ osc: 'blocked', oscAt: 1 });
    const failed = session({ osc: 'error', oscAt: 2 });
    const out = selectRunningSessions([idle, olderWorking, newerWorking, failed, blocked], ALL);
    expect(ids(out)).toEqual([blocked.id, failed.id, newerWorking.id, olderWorking.id, idle.id]);
    expect(topRunningBadge(out)).toBe('blocked');
    expect(topRunningBadge([])).toBeNull();
  });
});

describe('reconcileRunningOrder', () => {
  const options = ALL;
  const keys = (order: ReturnType<typeof reconcileRunningOrder>): string[] => order.map((item) => item.key);

  it('keeps rows in place through working, idle and progress updates', () => {
    const a = session({ osc: 'working', oscAt: 1 });
    const b = session({ osc: 'working', oscAt: 2 });
    const first = reconcileRunningOrder([], selectRunningSessions([a, b], options));
    expect(keys(first)).toEqual([b.key, a.key]);
    // a reports again (newer) and b goes idle: neither moves.
    const a2 = { ...a, programStatus: { state: 'working' as const, updatedAt: 99, progress: 40 } };
    const b2 = { ...b, programStatus: { state: 'idle' as const, updatedAt: 100 }, badge: 'idle' as const };
    const next = reconcileRunningOrder(first, selectRunningSessions([a2, b2], options));
    expect(keys(next)).toEqual(keys(first));
  });

  it('is idempotent', () => {
    const entries = selectRunningSessions(
      [session({ osc: 'working' }), session({ osc: 'blocked' }), session({ osc: 'idle' })],
      options,
    );
    const once = reconcileRunningOrder([], entries);
    expect(reconcileRunningOrder(once, entries)).toEqual(once);
  });

  it('moves a row only when it changes tier, to the top of the new tier', () => {
    const a = session({ osc: 'working', oscAt: 3 });
    const b = session({ osc: 'working', oscAt: 2 });
    const c = session({ osc: 'blocked', oscAt: 1 });
    const first = reconcileRunningOrder([], selectRunningSessions([a, b, c], options));
    expect(keys(first)).toEqual([c.key, a.key, b.key]);
    // b becomes blocked: joins the attention tier above c; a stays below.
    const bBlocked = { ...b, programStatus: { state: 'blocked' as const, updatedAt: 9 }, badge: 'blocked' as const };
    const second = reconcileRunningOrder(first, selectRunningSessions([a, bBlocked, c], options));
    expect(keys(second)).toEqual([b.key, c.key, a.key]);
    // c is answered and works again: drops to the top of the running tier.
    const cWorking = { ...c, programStatus: { state: 'working' as const, updatedAt: 10 }, badge: 'working' as const };
    const third = reconcileRunningOrder(second, selectRunningSessions([a, bBlocked, cWorking], options));
    expect(keys(third)).toEqual([b.key, c.key, a.key]);
  });

  it('a new session joins at the top of its tier; a finished one leaves the rest alone', () => {
    const a = session({ osc: 'working' });
    const b = session({ osc: 'blocked' });
    const first = reconcileRunningOrder([], selectRunningSessions([a, b], options));
    const fresh = session({ osc: 'working' });
    const second = reconcileRunningOrder(first, selectRunningSessions([a, b, fresh], options));
    expect(keys(second)).toEqual([b.key, fresh.key, a.key]);
    const third = reconcileRunningOrder(second, selectRunningSessions([a, fresh], options));
    expect(keys(third)).toEqual([fresh.key, a.key]);
  });

  it('orderRunningEntries follows the order and skips entries filtered out', () => {
    const a = session({ osc: 'working', oscAt: 2 });
    const b = session({ osc: 'working', oscAt: 1 });
    const entries = selectRunningSessions([a, b], options);
    const order = reconcileRunningOrder([], entries);
    expect(orderRunningEntries(order, entries.filter((entry) => entry.session.key === b.key)).map((entry) => entry.session.key)).toEqual([b.key]);
  });
});

describe('reconcileRunningOrder tiers', () => {
  it('puts failed sessions with the ones that need the user; finished ones below', () => {
    const working = session({ osc: 'working', oscAt: 5 });
    const failed = session({ osc: 'error', oscAt: 1 });
    const finished = session({ osc: 'done', oscAt: 9 });
    const order = reconcileRunningOrder([], selectRunningSessions([working, failed, finished], ALL));
    expect(order.map((item) => item.tier)).toEqual(['attention', 'running', 'running']);
    expect(order[0]?.key).toBe(failed.key);
    // working → done stays in the lower tier, so the row does not move.
    const workingDone = { ...working, programStatus: { state: 'done' as const, updatedAt: 99 }, badge: 'done' as const };
    const next = reconcileRunningOrder(order, selectRunningSessions([workingDone, failed, finished], ALL));
    expect(next).toEqual(order);
  });
});
