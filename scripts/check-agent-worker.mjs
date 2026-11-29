import { spawn } from 'node:child_process';
import { access, readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const electronPath = require('electron');
const workerPath = resolve('out/main/agent-worker.js');
const protocolSource = await readFile(resolve('src/shared/agent-protocol.ts'), 'utf8');
const protocolVersionMatch = protocolSource.match(/IRIS_AGENT_PROTOCOL_VERSION\s*=\s*(\d+)/);
if (!protocolVersionMatch) {
  throw new Error('Could not read the Iris Agent protocol version from source.');
}
const protocolVersion = Number(protocolVersionMatch[1]);
const commandShell = process.platform === 'win32'
  ? { kind: 'powershell', executable: 'powershell.exe', displayName: 'Windows PowerShell' }
  : { kind: 'posix', executable: process.env.SHELL || '/bin/bash', displayName: process.env.SHELL || '/bin/bash' };
await access(workerPath);
const artifactSources = [await readFile(workerPath, 'utf8')];
const chunksPath = resolve('out/main/chunks');
for (const entry of await readdir(chunksPath, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.js')) {
    artifactSources.push(await readFile(resolve(chunksPath, entry.name), 'utf8'));
  }
}
const artifactProtocolMatch = artifactSources
  .map((source) => source.match(/IRIS_AGENT_PROTOCOL_VERSION\s*=\s*(\d+)/))
  .find(Boolean);
if (!artifactProtocolMatch) {
  throw new Error('Could not read the Iris Agent protocol version from the compiled artifact.');
}
const artifactProtocolVersion = Number(artifactProtocolMatch[1]);
if (artifactProtocolVersion !== protocolVersion) {
  throw new Error(
    `Iris Agent Worker artifact is stale: source protocol v${protocolVersion}, artifact protocol v${artifactProtocolVersion}.`,
  );
}

const history = {
  revision: 7,
  anchor: { kind: 'workspace', path: '.iris/default' },
  messages: [],
};

function historyDigest(value) {
  const text = JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

const probe = `
  const { Worker } = require('node:worker_threads');
  const { mkdtempSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const agentDir = mkdtempSync(join(tmpdir(), 'iris-agent-worker-check-'));
  const worker = new Worker(${JSON.stringify(workerPath)});
  const timeout = setTimeout(() => {
    console.error('agent worker check timed out');
    process.exit(2);
  }, 15000);
  worker.once('error', (error) => {
    console.error(error);
    process.exit(3);
  });
  worker.on('message', async (message) => {
    if (message?.type === 'failure') {
      clearTimeout(timeout);
      console.error('agent worker failure [' + message.code + ']: ' + message.message);
      await worker.terminate();
      rmSync(agentDir, { recursive: true, force: true });
      process.exit(4);
    }
    if (!message || message.type !== 'ready') return;
    clearTimeout(timeout);
    console.log(JSON.stringify(message));
    await worker.terminate();
    rmSync(agentDir, { recursive: true, force: true });
  });
  worker.postMessage({
    version: ${protocolVersion},
    type: 'initialize',
    correlation: { sessionId: 'runtime-check', workerEpoch: 4 },
    history: ${JSON.stringify(history)},
    runtime: {
      cwd: process.cwd(),
      agentDir,
      providerProfileRoot: agentDir,
      commandShell: ${JSON.stringify(commandShell)},
    },
  });
`;

const result = await new Promise((resolveResult, reject) => {
  const child = spawn(electronPath, ['-e', probe], {
    cwd: process.cwd(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.once('error', reject);
  child.once('exit', (code) => resolveResult({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
});

if (result.code !== 0) {
  throw new Error(`Electron Agent Worker check failed (${result.code}): ${result.stderr}`);
}
const event = JSON.parse(result.stdout);
if (
  event.version !== protocolVersion ||
  event.type !== 'ready' ||
  event.correlation?.sessionId !== 'runtime-check' ||
  event.correlation?.workerEpoch !== 4 ||
  event.runtime?.protocolVersion !== protocolVersion ||
  event.runtime?.executorVersion !== 'iris-executor-1' ||
  event.runtime?.workerEpoch !== 4 ||
  event.runtime?.historyRevision !== 7 ||
  event.runtime?.historyMessageCount !== 0 ||
  event.runtime?.historyDigest !== historyDigest(history) ||
  event.runtime?.commandShell?.kind !== commandShell.kind ||
  event.runtime?.commandShell?.executable !== commandShell.executable
) {
  throw new Error(`Unexpected Agent Worker response: ${result.stdout}`);
}

console.log(
  `[agent-worker] Electron Node ${event.runtime.nodeVersion}, executor ${event.runtime.executorVersion}, protocol v${event.version}`,
);
