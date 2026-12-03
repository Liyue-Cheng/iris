/**
 * Issue 2026-12-02 新建文档扫描不到的潜在问题, follow-up finding 2: the ipc
 * executor filled `expectedScope` with the window's project at EXECUTION
 * time, overwriting the caller's. An instruction issued in project A and
 * queued behind the open of project B reached main addressed to B, which
 * main could not tell apart from a genuine B command.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstructionDefinition } from 'front-cpu';
import type { ProjectScope } from '@shared/types';
import { projectScopeState } from '@renderer/stores/project-scope-state';
import { ipcExecutor, stampProjectScope } from '@renderer/cpu/cpu-adapters/ipc-executor';

const invoke = vi.fn();
const scopeA: ProjectScope = { root: 'E:/probe/a', generation: 1 };
const scopeB: ProjectScope = { root: 'E:/probe/b', generation: 2 };

const isa = {
  'scoped.op': { meta: {}, executor: 'ipc', config: { channel: 'scoped:op', projectScoped: true } },
  'plain.op': { meta: {}, executor: 'ipc', config: { channel: 'plain:op' } },
} as unknown as Record<string, InstructionDefinition>;

const context = { correlationId: 'c-1' } as Parameters<typeof ipcExecutor>[2];

beforeAll(() => {
  vi.stubGlobal('window', { api: { invoke } });
});

beforeEach(() => {
  invoke.mockReset().mockResolvedValue('ok');
  projectScopeState.set(scopeA);
});

afterEach(() => {
  projectScopeState.set(null);
});

describe('project scope is fixed at dispatch, never at execution', () => {
  it('stamps the committed project onto a scoped payload at dispatch', () => {
    expect(stampProjectScope(isa, 'scoped.op', { path: 'x' })).toEqual({ path: 'x', expectedScope: scopeA });
  });

  it('keeps a scope the caller chose explicitly (also an explicit null)', () => {
    expect(stampProjectScope(isa, 'scoped.op', { path: 'x', expectedScope: scopeB })).toEqual({
      path: 'x',
      expectedScope: scopeB,
    });
    expect(stampProjectScope(isa, 'scoped.op', { expectedScope: null })).toEqual({ expectedScope: null });
  });

  it('leaves unscoped instructions alone', () => {
    const payload = { a: 1 };
    expect(stampProjectScope(isa, 'plain.op', payload)).toBe(payload);
  });

  it('an instruction issued in A and executed after B committed still says A', async () => {
    const payload = stampProjectScope(isa, 'scoped.op', { path: 'x' });
    projectScopeState.set(scopeB); // project B opened while the instruction queued
    await ipcExecutor({ channel: 'scoped:op', projectScoped: true }, payload, context);
    expect(invoke).toHaveBeenCalledWith('scoped:op', { path: 'x', expectedScope: scopeA }, { correlationId: 'c-1' });
  });

  it('refuses a scoped instruction that carries no scope instead of guessing', async () => {
    await expect(
      ipcExecutor({ channel: 'scoped:op', projectScoped: true }, { path: 'x' }, context),
    ).rejects.toThrow(/no expectedScope/);
    expect(invoke).not.toHaveBeenCalled();
  });
});
