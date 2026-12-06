import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { JtpInvokeRequest, JtpResponse } from '../jtp/protocol';
import type { JtpExecutionContext, JtpProvider } from '../jtp/provider';
import type { JtpToolDescriptor } from '../jtp/descriptor';

export interface JtpMcpServerConfig {
  id: string;
  command: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface JtpMcpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface JtpMcpResult {
  ok: boolean;
  result?: unknown;
  error?: { kind: 'unavailable' | 'execution' | 'protocol'; code: string; message: string; retryable: boolean };
}

const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_REQUESTS = 32;
const REQUEST_TIMEOUT_MS = 60_000;

/** Minimal MCP stdio bridge. MCP stays entirely behind this provider boundary. */
export class JtpMcpProvider implements JtpProvider {
  private process: ChildProcessWithoutNullStreams | null = null;
  private nextId = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private connecting: Promise<void> | null = null;

  constructor(
    private readonly config: JtpMcpServerConfig,
    private readonly requestTimeoutMs = REQUEST_TIMEOUT_MS,
  ) {}

  async connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    if (this.process) return;
    const connecting = this.connectNow();
    this.connecting = connecting;
    try { await connecting; }
    finally { if (this.connecting === connecting) this.connecting = null; }
  }

  private async connectNow(): Promise<void> {
    this.process = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd,
      env: { ...process.env, ...this.config.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const child = this.process;
    let buffered = Buffer.alloc(0);
    const fail = (error: Error): void => {
      if (this.process !== child) return;
      buffered = Buffer.alloc(0);
      this.process = null;
      this.failPending(error);
      try { child.kill(); } catch { /* the process may already be gone */ }
    };
    child.on('error', fail);
    child.on('exit', () => fail(new Error('MCP server exited')));
    // Pipe errors are separate EventEmitters from ChildProcess. An unhandled
    // EPIPE here otherwise terminates the shared Electron main process.
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    child.stderr.on('error', fail);
    child.stderr.resume();
    child.stdout.on('end', () => fail(new Error('MCP server closed its output')));
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.process !== child) return;
      buffered = Buffer.concat([buffered, chunk]);
      let newline: number;
      while ((newline = buffered.indexOf(10)) !== -1) {
        if (newline > MAX_MESSAGE_BYTES) { fail(new Error('MCP response exceeds size limit')); return; }
        const line = buffered.subarray(0, newline).toString('utf8');
        buffered = buffered.subarray(newline + 1);
        this.handleLine(line);
      }
      if (buffered.length > MAX_MESSAGE_BYTES) fail(new Error('MCP response exceeds size limit'));
    });
    try {
      await this.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'iris-jtp', version: '0.1' } });
      if (this.process !== child) throw new Error('MCP connection closed during initialization');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  async listTools(): Promise<JtpMcpTool[]> {
    await this.connect();
    const response = await this.request('tools/list', {});
    const tools = response?.tools;
    return Array.isArray(tools) ? tools.filter((tool): tool is JtpMcpTool => Boolean(tool && typeof tool.name === 'string')) : [];
  }

  async call(tool: string, arguments_: Record<string, unknown>): Promise<JtpMcpResult> {
    try {
      await this.connect();
      const result = await this.request('tools/call', { name: tool, arguments: arguments_ });
      return { ok: !result?.isError, result };
    } catch (error) {
      return { ok: false, error: { kind: 'execution', code: 'MCP_CALL_FAILED', message: error instanceof Error ? error.message : String(error), retryable: false } };
    }
  }

  async invoke(request: JtpInvokeRequest, _context: JtpExecutionContext): Promise<JtpResponse> {
    const prefix = `mcp.${this.config.id}.`;
    const toolName = request.tool.startsWith(prefix) ? request.tool.slice(prefix.length) : request.tool;
    const result = await this.call(toolName, request.arguments);
    return result.ok
      ? { id: request.id, ok: true, result: result.result }
      : { id: request.id, ok: false, error: result.error ?? { kind: 'execution', code: 'MCP_CALL_FAILED', message: 'MCP call failed', retryable: false } };
  }

  async close(): Promise<void> {
    const child = this.process;
    this.process = null;
    this.failPending(new Error('MCP provider closed'));
    try { child?.kill(); } catch { /* already exited */ }
  }

  private request(method: string, params: unknown): Promise<any> {
    const child = this.process;
    if (!child) return Promise.reject(new Error('MCP provider is not connected'));
    if (this.pending.size >= MAX_PENDING_REQUESTS) return Promise.reject(new Error('Too many pending MCP requests'));
    const data = JSON.stringify({ jsonrpc: '2.0', id: this.nextId + 1, method, params }) + '\n';
    if (Buffer.byteLength(data) + child.stdin.writableLength > MAX_MESSAGE_BYTES) {
      return Promise.reject(new Error('MCP request exceeds buffered output limit'));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); this.pending.delete(id); resolve(value); },
        reject: (error) => { clearTimeout(timer); this.pending.delete(id); reject(error); },
      });
      try {
        child.stdin.write(data, (error) => {
          if (error) this.pending.get(id)?.reject(error);
        });
      } catch (error) {
        this.pending.get(id)?.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private handleLine(line: string): void {
    let message: any;
    try { message = JSON.parse(line); } catch { return; }
    if (typeof message?.id !== 'number') return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.error) pending.reject(new Error(typeof message.error.message === 'string'
      ? message.error.message : 'MCP protocol error'));
    else pending.resolve(message.result);
  }

  private failPending(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

export function mcpJtpToolId(serverId: string, toolName: string): string {
  return `mcp.${serverId}.${toolName}`;
}

export function mcpCallId(): string { return randomUUID(); }

/** Discover MCP tools and project them into ordinary JTP descriptors. */
export async function discoverMcpDescriptors(
  provider: JtpMcpProvider,
  serverId: string,
): Promise<JtpToolDescriptor[]> {
  const tools = await provider.listTools();
  return tools.map((tool) => ({
    id: mcpJtpToolId(serverId, tool.name),
    title: tool.name,
    description: typeof tool.description === 'string' ? tool.description : `MCP tool ${tool.name}`,
    inputSchema: tool.inputSchema ?? { type: 'object' },
    effects: 'external' as const,
    provider: `mcp:${serverId}`,
    enabledByDefault: true,
  }));
}
