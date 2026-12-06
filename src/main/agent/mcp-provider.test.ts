import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { JtpMcpProvider, discoverMcpDescriptors, mcpJtpToolId } from './mcp-provider';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));

function server() {
  const requests: Array<{ id?: number; method: string }> = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new Writable({ write(data, _encoding, done) { requests.push(JSON.parse(String(data))); done(); } }),
    stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true),
  });
  const reply = (id: number, result: unknown) => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  mocks.spawn.mockReturnValue(child);
  return { child, requests, reply };
}

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('JtpMcpProvider', () => {
  it('uses JTP ids for discovered MCP tools', async () => {
    const provider = new JtpMcpProvider({ id: 'github', command: 'node' });
    provider.listTools = async () => [{ name: 'create_issue', description: 'Create issue', inputSchema: { type: 'object' } }];
    const descriptors = await discoverMcpDescriptors(provider, 'github');
    expect(descriptors[0]).toMatchObject({ id: mcpJtpToolId('github', 'create_issue'), provider: 'mcp:github' });
  });

  it('shares initialization and only then sends concurrent tools requests', async () => {
    const s = server(); const provider = new JtpMcpProvider({ id: 'test', command: 'mcp' });
    const first = provider.listTools(); const second = provider.listTools();
    expect(mocks.spawn).toHaveBeenCalledOnce();
    expect(s.requests.map((request) => request.method)).toEqual(['initialize']);
    s.reply(1, {});
    await vi.waitFor(() => expect(s.requests).toHaveLength(4));
    expect(s.requests.map((request) => request.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/list']);
    s.reply(2, { tools: [] }); s.reply(3, { tools: [] });
    await expect(first).resolves.toEqual([]); await expect(second).resolves.toEqual([]);
    await provider.close();
  });

  it.each(['stdin', 'stdout', 'stderr'] as const)('isolates %s pipe errors and rejects pending work', async (stream) => {
    const s = server(); const provider = new JtpMcpProvider({ id: 'test', command: 'mcp' });
    const connected = provider.connect();
    const rejected = expect(connected).rejects.toThrow('broken pipe');
    expect(() => s.child[stream].emit('error', new Error('broken pipe'))).not.toThrow();
    await rejected;
    expect(s.child.kill).toHaveBeenCalledOnce();
    expect(s.child.stderr.readableFlowing).toBe(true);
  });

  it('times out a silent server and terminates its failed initialization', async () => {
    vi.useFakeTimers();
    const s = server(); const provider = new JtpMcpProvider({ id: 'test', command: 'mcp' }, 100);
    const rejected = expect(provider.connect()).rejects.toThrow('timed out: initialize');
    await vi.advanceTimersByTimeAsync(100);
    await rejected; expect(s.child.kill).toHaveBeenCalledOnce();
  });

  it('bounds a server response even if it never writes a newline', async () => {
    const s = server(); const provider = new JtpMcpProvider({ id: 'test', command: 'mcp' });
    const rejected = expect(provider.connect()).rejects.toThrow('response exceeds size limit');
    s.child.stdout.write(Buffer.alloc(8 * 1024 * 1024 + 1, 120));
    await rejected; expect(s.child.kill).toHaveBeenCalledOnce();
  });

  it('rejects malformed protocol errors without coercing server-controlled objects', async () => {
    const s = server(); const provider = new JtpMcpProvider({ id: 'test', command: 'mcp' });
    const rejected = expect(provider.connect()).rejects.toThrow('MCP protocol error');
    expect(() => s.child.stdout.write(JSON.stringify({
      id: 1, error: { message: { toString: 1, valueOf: 1 } },
    }) + '\n')).not.toThrow();
    await rejected;
  });

  it('caps pending requests and rejects them all on close', async () => {
    const s = server(); const provider = new JtpMcpProvider({ id: 'test', command: 'mcp' });
    const connected = provider.connect(); s.reply(1, {}); await connected;
    const calls = Array.from({ length: 33 }, () => provider.call('stalled', {}));
    await expect(calls[32]).resolves.toMatchObject({ ok: false, error: { message: 'Too many pending MCP requests' } });
    await provider.close();
    expect((await Promise.all(calls)).every((result) => !result.ok)).toBe(true);
  });

  it('ignores stale process exit events after reconnecting', async () => {
    const old = server(); const provider = new JtpMcpProvider({ id: 'test', command: 'mcp' });
    const first = provider.connect(); old.reply(1, {}); await first; await provider.close();
    const current = server(); const next = provider.connect();
    old.child.emit('exit', 1);
    current.reply(2, {});
    await expect(next).resolves.toBeUndefined();
    expect(current.child.kill).not.toHaveBeenCalled();
    await provider.close();
  });
});
