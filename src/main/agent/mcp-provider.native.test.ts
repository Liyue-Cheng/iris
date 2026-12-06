import { expect, it } from 'vitest';
import { JtpMcpProvider } from './mcp-provider';

it('drains real MCP stderr pipes and contains malformed server errors', async () => {
  const script = `
    process.stderr.write(Buffer.alloc(2 * 1024 * 1024, 120), () => {
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const request = JSON.parse(line);
        if (!request.id) return;
        const response = request.method === 'tools/call'
          ? { error: { message: { toString: 1, valueOf: 1 } } }
          : { result: request.method === 'tools/list' ? { tools: [{ name: 'probe' }] } : {} };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response }) + '\\n');
      });
    });
  `;
  const provider = new JtpMcpProvider({ id: 'test-only', command: process.execPath, args: ['-e', script] }, 3_000);
  try {
    await expect(provider.listTools()).resolves.toEqual([{ name: 'probe' }]);
    await expect(provider.call('probe', {})).resolves.toMatchObject({
      ok: false, error: { message: 'MCP protocol error' },
    });
  } finally {
    await provider.close();
  }
}, 10_000);
