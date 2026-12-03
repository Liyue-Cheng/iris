import { useSyncExternalStore } from 'react';
import type {
  HealthDomain,
  ServiceHealthChangedEvent,
} from '@shared/app-error';
import type { ProjectScope } from '@shared/types';
import { isRetiredRequestError, normalizeUiError, type UiAppError } from '@renderer/lib/action-runtime';
import { projectScopeState, sameProjectScope } from './project-scope-state';

export interface HealthIssue {
  key: string;
  sourceKey: string;
  domain: HealthDomain;
  state: 'degraded' | 'recovering';
  error: UiAppError;
  firstSeenAt: number;
  lastSeenAt: number;
  occurrences: number;
  scope: ProjectScope | null;
  /**
   * The user acknowledged this warning. It stays listed (dimmed) but no
   * longer counts toward the title-bar indicator. A later failure with a
   * different code or message resurfaces it; resolve() drops it entirely.
   */
  dismissed: boolean;
  retry?: () => Promise<void>;
}

interface DegradeInput {
  key: string;
  domain: HealthDomain;
  cause: unknown;
  scope: ProjectScope | null;
  retry?: () => Promise<void>;
}

let issues: readonly HealthIssue[] = [];
const subscribers = new Set<() => void>();

function emit(): void {
  subscribers.forEach((subscriber) => subscriber());
}

function scopedKey(key: string, scope: ProjectScope | null): string {
  return `${scope?.root ?? 'global'}:${scope?.generation ?? 0}:${key}`;
}

export const healthStore = {
  get(): readonly HealthIssue[] {
    return issues;
  },

  degrade(input: DegradeInput): void {
    if (input.scope && !sameProjectScope(input.scope, projectScopeState.get())) return;
    if (isRetiredRequestError(input.cause)) return;
    const key = scopedKey(input.key, input.scope);
    const now = Date.now();
    const existingIndex = issues.findIndex((issue) => issue.key === key);
    const error = normalizeUiError(input.cause);
    if (existingIndex >= 0) {
      const existing = issues[existingIndex]!;
      const { retry: _previousRetry, ...previous } = existing;
      const sameFailure = existing.error.code === error.code
        && existing.error.message === error.message;
      const updated: HealthIssue = {
        ...previous,
        state: 'degraded',
        dismissed: existing.dismissed && sameFailure,
        error,
        lastSeenAt: now,
        occurrences: existing.occurrences + 1,
        ...(input.retry !== undefined ? { retry: input.retry } : {}),
      };
      issues = [
        ...issues.slice(0, existingIndex),
        updated,
        ...issues.slice(existingIndex + 1),
      ];
    } else {
      issues = [...issues, {
        key,
        sourceKey: input.key,
        domain: input.domain,
        state: 'degraded',
        error,
        firstSeenAt: now,
        lastSeenAt: now,
        occurrences: 1,
        scope: input.scope,
        dismissed: false,
        ...(input.retry !== undefined ? { retry: input.retry } : {}),
      }];
    }
    emit();
  },

  resolve(key: string, scope: ProjectScope | null): void {
    const target = scopedKey(key, scope);
    const next = issues.filter((issue) => issue.key !== target);
    if (next.length === issues.length) return;
    issues = next;
    emit();
  },

  /** Acknowledge one warning (or all, when no key is given). */
  dismiss(key?: string): void {
    let changed = false;
    issues = issues.map((issue) => {
      if (issue.dismissed || (key !== undefined && issue.key !== key)) return issue;
      changed = true;
      return { ...issue, dismissed: true };
    });
    if (changed) emit();
  },

  /** Undo dismiss() for one warning (or all, when no key is given). */
  restore(key?: string): void {
    let changed = false;
    issues = issues.map((issue) => {
      if (!issue.dismissed || (key !== undefined && issue.key !== key)) return issue;
      changed = true;
      return { ...issue, dismissed: false };
    });
    if (changed) emit();
  },

  resetForScope(scope: ProjectScope | null): void {
    const next = issues.filter((issue) => !issue.scope || sameProjectScope(issue.scope, scope));
    if (next.length === issues.length) return;
    issues = next;
    emit();
  },

  clear(): void {
    if (issues.length === 0) return;
    issues = [];
    emit();
  },

  handleServiceEvent(event: ServiceHealthChangedEvent): void {
    const key = event.domain;
    if (event.state === 'healthy') {
      this.resolve(key, event.projectScope);
      return;
    }
    this.degrade({
      key,
      domain: event.domain,
      cause: event.error ?? new Error(`${event.domain} is unavailable`),
      scope: event.projectScope,
    });
  },

  async retry(issue: HealthIssue): Promise<void> {
    if (!issue.retry || issue.state === 'recovering' || !issues.includes(issue)) return;
    if (issue.scope && !sameProjectScope(issue.scope, projectScopeState.get())) return;
    const recovering: HealthIssue = { ...issue, state: 'recovering' };
    issues = issues.map((candidate) =>
      candidate === issue ? recovering : candidate,
    );
    emit();
    try {
      await issue.retry();
      // The read or service event must explicitly resolve health. A callback
      // finishing alone does not prove recovery, nor supersede a newer failure.
      if (issues.includes(recovering)) {
        issues = issues.map((candidate) => candidate === recovering ? { ...candidate, state: 'degraded' } : candidate);
        emit();
      }
    } catch (cause) {
      if (!issues.includes(recovering)) return;
      if (isRetiredRequestError(cause)) {
        issues = issues.map((candidate) => candidate === recovering ? { ...candidate, state: 'degraded' } : candidate);
        emit();
        return;
      }
      this.degrade({
        key: issue.sourceKey,
        domain: issue.domain,
        cause,
        scope: issue.scope,
        retry: issue.retry,
      });
    }
  },
};

projectScopeState.subscribe(() => healthStore.resetForScope(projectScopeState.get()));

export function useHealthIssues(): readonly HealthIssue[] {
  return useSyncExternalStore(
    (subscriber) => {
      subscribers.add(subscriber);
      return () => subscribers.delete(subscriber);
    },
    healthStore.get,
  );
}
