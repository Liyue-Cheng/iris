import { describe, expect, it, vi } from 'vitest';
import { Type } from 'typebox';
import { JtpRegistry } from './registry';
import { JtpRuntime } from './runtime';

describe('JtpRuntime', () => {
  it('closes each owned provider once, keeps other runtimes alive, and finishes despite failures', async () => {
    const registry = new JtpRegistry();
    const provider = { invoke: vi.fn(), close: vi.fn(async () => { throw new Error('process cleanup failed'); }) };
    const otherProvider = { invoke: vi.fn(), close: vi.fn(async () => {}) };
    const unrelatedProvider = { invoke: vi.fn(), close: vi.fn(async () => {}) };
    const unrelatedRegistry = new JtpRegistry();
    const descriptor = { title: 'Tool', description: 'Test tool', inputSchema: Type.Object({}), effects: 'read' as const, provider: 'test', enabledByDefault: true };
    registry.register({ ...descriptor, id: 'first' }, provider);
    registry.register({ ...descriptor, id: 'second' }, provider);
    registry.register({ ...descriptor, id: 'third' }, otherProvider);
    unrelatedRegistry.register({ ...descriptor, id: 'unrelated' }, unrelatedProvider);
    const runtime = new JtpRuntime(registry); const unrelated = new JtpRuntime(unrelatedRegistry);
    await expect(runtime.close()).rejects.toThrow('JTP provider shutdown failed');
    await expect(runtime.close()).rejects.toThrow('JTP provider shutdown failed');
    expect(provider.close).toHaveBeenCalledOnce(); expect(otherProvider.close).toHaveBeenCalledOnce();
    expect(unrelatedProvider.close).not.toHaveBeenCalled();
    await expect(runtime.invoke({ id: 'late', tool: 'third', arguments: {} })).resolves.toMatchObject({
      ok: false, error: { code: 'RUNTIME_CLOSED' },
    });
    await unrelated.close();
  });

  it('validates, routes, disables, and deduplicates calls', async () => {
    const invoke = vi.fn(async (request: { id: string }) => ({ id: request.id, ok: true as const, result: { value: 1 } }));
    const registry = new JtpRegistry();
    registry.register({ id: 'test.read', title: 'Read', description: 'Read value', inputSchema: Type.Object({ key: Type.String() }), effects: 'read', provider: 'test', enabledByDefault: true }, { invoke });
    const runtime = new JtpRuntime(registry);
    expect((await runtime.invoke({ id: 'bad', tool: 'test.read', arguments: {} })).ok).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect(await runtime.invoke({ id: 'one', tool: 'test.read', arguments: { key: 'a' } })).toEqual({ id: 'one', ok: true, result: { value: 1 } });
    expect((await runtime.invoke({ id: 'one', tool: 'test.read', arguments: { key: 'a' } })).ok).toBe(false);
    registry.setEnabled([]);
    expect((await runtime.invoke({ id: 'two', tool: 'test.read', arguments: { key: 'a' } })).ok).toBe(false);
  });
});
