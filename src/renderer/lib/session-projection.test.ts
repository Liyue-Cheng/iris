import { describe, expect, it } from 'vitest';
import type { IrisAgentSessionInfo, ProgramStatusSnapshot, TerminalSessionInfo } from '@shared/types';
import {
  aggregateSessionBadge,
  irisAgentSessionProjection,
  projectSessions,
  sessionProjectionAnchorKey,
  terminalSessionProjection,
} from './session-projection';

const terminal = (overrides: Partial<TerminalSessionInfo> = {}): TerminalSessionInfo => ({
  id: 't1', docPath: 'issue/a.md', workspacePath: null, agentId: 'shell',
  displayName: 'Shell', terminalTitle: null, projectRoot: 'C:/p', projectGeneration: 1,
  cols: 80, rows: 24, pid: 1, state: 'idle', createdAt: 1, ...overrides,
});

const report = (state: ProgramStatusSnapshot['state']): ProgramStatusSnapshot => ({
  state,
  updatedAt: 10,
});

const agent = (overrides: Partial<IrisAgentSessionInfo> = {}): IrisAgentSessionInfo => ({
  id: 'a1', kind: 'iris-agent', anchor: { kind: 'document', path: 'issue/a.md' },
  model: null, projectRoot: 'C:/p', projectGeneration: 1, displayName: 'Iris Agent',
  state: 'ready', createdAt: 2, updatedAt: 3, revision: 1, workerEpoch: 0, currentIntentId: null,
  intents: [], terminals: [], canRewindLatestIntent: false, selfHostingEligible: false, ...overrides,
});

describe('session projection', () => {
  it('keeps a restarted command in its previous position among other sessions', () => {
    const restarted = terminal({ id: 'new', toolbarPositionAt: 1, createdAt: 10 });
    expect(projectSessions([restarted], [agent()]).map(s => s.id)).toEqual(['new', 'a1']);
  });
  it('uses typed keys and preserves anchor namespaces', () => {
    const terminalView = terminalSessionProjection(terminal());
    const agentView = irisAgentSessionProjection(agent());
    expect(terminalView.key).toBe('terminal:t1');
    expect(agentView.key).toBe('iris-agent:a1');
    expect(sessionProjectionAnchorKey(agentView.anchor)).toBe('issue/a.md');
  });

  it('merges domain sessions in creation order and gives active priority', () => {
    const views = projectSessions([terminal({ state: 'active' })], [agent()]);
    expect(views.map((view) => view.key)).toEqual(['terminal:t1', 'iris-agent:a1']);
    expect(aggregateSessionBadge(views, 'issue/a.md')).toBe('working');
  });

  it('keeps the old idle dot and draws nothing for an exited session', () => {
    expect(aggregateSessionBadge(projectSessions([terminal({ state: 'idle' })], []), 'issue/a.md')).toBe('idle');
    expect(aggregateSessionBadge(projectSessions([terminal({ state: 'exited' })], []), 'issue/a.md')).toBeNull();
  });

  it('paints the reported state instead of the output heuristic', () => {
    const blocked = projectSessions(
      [terminal({ state: 'active', programStatus: report('blocked') })],
      [],
    );
    expect(aggregateSessionBadge(blocked, 'issue/a.md')).toBe('blocked');

    const working = projectSessions(
      [terminal({ state: 'idle', programStatus: report('working') })],
      [],
    );
    expect(aggregateSessionBadge(working, 'issue/a.md')).toBe('working');

    const failed = projectSessions(
      [terminal({ state: 'exited', programStatus: report('error') })],
      [],
    );
    expect(aggregateSessionBadge(failed, 'issue/a.md')).toBe('error');
  });

  it('keeps a finished result after the terminal exits', () => {
    const views = projectSessions(
      [terminal({ state: 'exited', programStatus: report('done') })],
      [],
    );
    expect(views[0]?.badge).toBe('done');
    expect(aggregateSessionBadge(views, 'issue/a.md')).toBe('done');
  });

  it('stops consulting the heuristic once any terminal on the document reported', () => {
    // An idle agent beside a busy shell: the report owns the document, so the
    // shell's output no longer paints the row blue.
    const views = projectSessions(
      [
        terminal({ id: 't1', state: 'idle', programStatus: report('idle') }),
        terminal({ id: 't2', state: 'active' }),
      ],
      [],
    );
    expect(aggregateSessionBadge(views, 'issue/a.md')).toBe('idle');

    // With no report at all, the heuristic still applies (a silent or broken
    // reporter degrades to the old behavior instead of a blank row).
    const heuristic = projectSessions(
      [terminal({ id: 't1', state: 'idle' }), terminal({ id: 't2', state: 'active' })],
      [],
    );
    expect(aggregateSessionBadge(heuristic, 'issue/a.md')).toBe('working');
  });

  it('ranks reported records blocked > error > working > done', () => {
    const views = projectSessions(
      [
        terminal({ id: 't1', state: 'idle', programStatus: report('done') }),
        terminal({ id: 't2', state: 'idle', programStatus: report('working') }),
        terminal({ id: 't3', state: 'idle', programStatus: report('error') }),
        terminal({ id: 't4', state: 'idle', programStatus: report('blocked') }),
      ],
      [],
    );
    expect(aggregateSessionBadge(views, 'issue/a.md')).toBe('blocked');
  });

  it('does not aggregate sessions anchored elsewhere', () => {
    const views = projectSessions(
      [terminal({ id: 't1', docPath: 'issue/b.md', state: 'active' })],
      [],
    );
    expect(aggregateSessionBadge(views, 'issue/a.md')).toBeNull();
    expect(aggregateSessionBadge(views, 'issue/b.md')).toBe('working');
  });

  it('projects an orphaned document session under its fallback workspace', () => {
    const view = terminalSessionProjection(
      terminal({
        docPath: null,
        workspacePath: '.iris/platform',
        orphanedDocPath: '.iris/platform/issue/deleted.md',
      }),
    );

    expect(view.anchor).toEqual({ kind: 'workspace', path: '.iris/platform' });
    expect(view.orphanedDocPath).toBe('.iris/platform/issue/deleted.md');
    expect(sessionProjectionAnchorKey(view.anchor)).toBe('ws:.iris/platform');
  });
});
