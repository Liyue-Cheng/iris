import { describe, expect, it } from 'vitest';
import type { IrisAgentSessionInfo, ProgramStatusSnapshot, TerminalSessionInfo } from '@shared/types';
import { SessionTransitionTracker } from './session-notifications';

function terminal(programStatus: ProgramStatusSnapshot | null, patch: Partial<TerminalSessionInfo> = {}): TerminalSessionInfo {
  return {
    id: 't1',
    docPath: '.iris/default/issue/a.md',
    workspacePath: '.iris/default',
    agentId: 'claude',
    displayName: 'claude',
    terminalTitle: null,
    projectRoot: 'E:/p',
    projectGeneration: 1,
    cols: 80,
    rows: 24,
    pid: 1,
    state: 'idle',
    programStatus,
    createdAt: 0,
    ...patch,
  };
}

function agent(patch: Partial<IrisAgentSessionInfo>): IrisAgentSessionInfo {
  return {
    id: 'a1',
    kind: 'iris-agent',
    anchor: { kind: 'workspace', path: '.iris/default' },
    model: null,
    projectRoot: 'E:/p',
    projectGeneration: 1,
    displayName: 'Iris Agent',
    state: 'idle',
    createdAt: 0,
    updatedAt: 0,
    revision: 1,
    workerEpoch: 1,
    currentIntentId: null,
    intents: [],
    ...patch,
  } as IrisAgentSessionInfo;
}

describe('SessionTransitionTracker — terminals', () => {
  it('treats the first sighting as a baseline, even when already blocked', () => {
    const tracker = new SessionTransitionTracker();
    expect(tracker.observe([terminal({ state: 'blocked', kind: 'permission', updatedAt: 1 })], [])).toEqual([]);
  });

  it('reports blocked with its kind and msg, then done with the observed duration', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([terminal(null)], []);
    expect(tracker.observe([terminal({ state: 'working', updatedAt: 1_000 })], [])).toEqual([]);
    const blocked = tracker.observe([terminal({ state: 'blocked', kind: 'question', msg: 'Deploy?', updatedAt: 5_000 })], []);
    expect(blocked).toEqual([expect.objectContaining({
      reason: 'attention', blockedKind: 'question', detail: 'Deploy?', sessionId: 't1',
      anchor: { kind: 'document', path: '.iris/default/issue/a.md' },
    })]);
    expect(tracker.observe([terminal({ state: 'working', updatedAt: 9_000 })], [])).toEqual([]);
    expect(tracker.observe([terminal({ state: 'done', updatedAt: 61_000 })], [])).toEqual([
      expect.objectContaining({ reason: 'done', durationMs: 60_000 }),
    ]);
  });

  it('reports error once and does not repeat while the record stays', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([terminal({ state: 'working', updatedAt: 1 })], []);
    expect(tracker.observe([terminal({ state: 'error', updatedAt: 2 })], [])).toHaveLength(1);
    expect(tracker.observe([terminal({ state: 'error', updatedAt: 2 }, { state: 'exited' })], [])).toEqual([]);
  });

  it('leaves done without a duration when the work was never seen starting', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([terminal({ state: 'working', updatedAt: 1 })], []); // baseline mid-work
    const [event] = tracker.observe([terminal({ state: 'done', updatedAt: 99_000 })], []);
    expect(event).toMatchObject({ reason: 'done' });
    expect(event).not.toHaveProperty('durationMs');
  });

  it('ignores the output heuristic entirely', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([terminal(null, { state: 'active' })], []);
    expect(tracker.observe([terminal(null, { state: 'idle' })], [])).toEqual([]);
    expect(tracker.observe([terminal(null, { state: 'exited' })], [])).toEqual([]);
  });

  it('forgets removed sessions so a reappearance is a new baseline', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([terminal({ state: 'working', updatedAt: 1 })], []);
    tracker.observe([], []);
    expect(tracker.observe([terminal({ state: 'blocked', updatedAt: 2 })], [])).toEqual([]);
  });
});

describe('SessionTransitionTracker — Iris Agent', () => {
  it('reports a finished turn with its duration', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([], [agent({ state: 'idle', updatedAt: 0 })]);
    tracker.observe([], [agent({ state: 'running', updatedAt: 10_000 })]);
    tracker.observe([], [agent({ state: 'waiting-tool', updatedAt: 20_000 })]);
    expect(tracker.observe([], [agent({ state: 'idle', updatedAt: 70_000 })])).toEqual([
      expect.objectContaining({ reason: 'done', kind: 'iris-agent', durationMs: 60_000 }),
    ]);
  });

  it('stays quiet when the user stopped the turn', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([], [agent({ state: 'idle' })]);
    tracker.observe([], [agent({ state: 'running', updatedAt: 1 })]);
    tracker.observe([], [agent({ state: 'stopping', updatedAt: 2 })]);
    expect(tracker.observe([], [agent({ state: 'idle', updatedAt: 99_000 })])).toEqual([]);
    expect(tracker.observe([], [agent({ state: 'paused', pause: { reason: 'user', message: '' } })])).toEqual([]);
  });

  it('maps pauses: auth needs a person, failures are errors, restarts are silent', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([], [agent({ state: 'running' })]);
    expect(tracker.observe([], [agent({ state: 'paused', pause: { reason: 'auth', message: 'Log in' } })])).toEqual([
      expect.objectContaining({ reason: 'attention', agentAttention: 'auth', detail: 'Log in' }),
    ]);
    tracker.observe([], [agent({ state: 'running' })]);
    expect(tracker.observe([], [agent({ state: 'paused', pause: { reason: 'provider', message: '429' } })])).toEqual([
      expect.objectContaining({ reason: 'error', detail: '429' }),
    ]);
    tracker.observe([], [agent({ state: 'running' })]);
    expect(tracker.observe([], [agent({ state: 'paused', pause: { reason: 'restart', message: '' } })])).toEqual([]);
  });

  it('reports a new supervision alert once', () => {
    const tracker = new SessionTransitionTracker();
    tracker.observe([], [agent({ state: 'running' })]);
    const alert = { terminalId: 'x', evidence: 'Press y to continue', createdAt: 1 };
    expect(tracker.observe([], [agent({ state: 'running', supervisionAlert: alert })])).toEqual([
      expect.objectContaining({ reason: 'attention', agentAttention: 'supervision', detail: 'Press y to continue' }),
    ]);
    expect(tracker.observe([], [agent({ state: 'running', supervisionAlert: alert })])).toEqual([]);
  });
});
