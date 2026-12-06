import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { expect, it } from 'vitest';

const compiled = transformSync(readFileSync(new URL('./console-sink.ts', import.meta.url), 'utf8'), {
  loader: 'ts', format: 'cjs', target: 'node22',
}).code;

async function probe(stream: 'stdout' | 'stderr', guarded: boolean) {
  // The IPC channel stays connected while the parent closes the real OS pipe.
  // A global crash handler proves whether the error escaped the output guard.
  const script = `${compiled}
    const failures = [];
    process.on('uncaughtException', error => {
      process.send({ fatal: true, code: error.code });
      process.exitCode = 92;
      process.disconnect();
    });
    const write = ${guarded} ? module.exports.createConsoleSink({
      console, stdout: process.stdout, stderr: process.stderr,
      onError: (stream, error) => failures.push({ stream, code: error.code }),
    }) : undefined;
    process.once('message', () => {
      process[${JSON.stringify(stream)}].write('native broken pipe probe\\n');
      setTimeout(() => {
        if (!process.connected) return;
        if (write) write('info', ['later logging remains safe']);
        process.send({ survived: true, failures });
        process.disconnect();
      }, 150);
    });
    process.send({ ready: true });
  `;
  const child = spawn(process.execPath, ['-e', script], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const messages: Array<Record<string, unknown>> = [];
  child.stdout!.resume();
  child.stderr!.resume();
  return await new Promise<{ code: number | null; messages: Array<Record<string, unknown>> }>((resolve, reject) => {
    const deadline = setTimeout(() => {
      child.kill();
      reject(new Error(`Broken ${stream} probe timed out`));
    }, 5_000);
    child.on('error', (error) => { clearTimeout(deadline); reject(error); });
    child.on('message', (message: Record<string, unknown>) => {
      messages.push(message);
      if (message.ready) {
        const pipe = child[stream]!;
        pipe.once('close', () => child.send('write'));
        pipe.destroy();
      }
    });
    child.on('exit', (code) => { clearTimeout(deadline); resolve({ code, messages }); });
  });
}

it.each(['stdout', 'stderr'] as const)('contains a real disconnected %s pipe in a child process', async (stream) => {
  const unguarded = await probe(stream, false);
  expect(unguarded.code).toBe(92);
  expect(unguarded.messages.some((message) => message.fatal)).toBe(true);

  const guarded = await probe(stream, true);
  expect(guarded.code).toBe(0);
  expect(guarded.messages.some((message) => message.fatal)).toBe(false);
  expect(guarded.messages).toContainEqual({
    survived: true,
    failures: [{ stream, code: expect.any(String) }],
  });
}, 15_000);
