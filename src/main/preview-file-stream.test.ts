import { mkdtemp, writeFile, appendFile, rm, open } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { previewFileStream } from './preview-file-stream';

let directory: string;
let file: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'iris-preview-stream-'));
  file = join(directory, 'asset.bin');
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

it('streams large files in bounded chunks and never reads appended bytes', async () => {
  await writeFile(file, Buffer.alloc(1024 * 1024, 7));
  const body = await previewFileStream(file, 2 * 1024 * 1024, new AbortController().signal);
  await appendFile(file, Buffer.alloc(1024, 9));
  const reader = body!.getReader();
  let bytes = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    expect(result.value.byteLength).toBeLessThanOrEqual(64 * 1024);
    expect(result.value.every((byte: number) => byte === 7)).toBe(true);
    bytes += result.value.byteLength;
  }
  expect(bytes).toBe(1024 * 1024);
});

it('rejects oversized files and permits empty files', async () => {
  await writeFile(file, 'large');
  await expect(previewFileStream(file, 2, new AbortController().signal)).rejects.toThrow('size limit');
  await writeFile(file, '');
  expect(await previewFileStream(file, 2, new AbortController().signal)).toBeNull();
});

it.each(['cancel', 'abort'] as const)('closes the descriptor on consumer %s', async (method) => {
  await writeFile(file, Buffer.alloc(1024 * 1024));
  // Observe real file ownership through the handle used by createReadStream.
  const temporary = await open(file);
  const prototype = Object.getPrototypeOf(temporary);
  await temporary.close();
  const streams: import('node:fs').ReadStream[] = [];
  const original = prototype.createReadStream;
  const spy = vi.spyOn(prototype, 'createReadStream').mockImplementation(function (this: object, options: unknown) {
    const stream = original.call(this, options);
    streams.push(stream);
    return stream;
  });
  try {
    const controller = new AbortController();
    const body = await previewFileStream(file, 2 * 1024 * 1024, controller.signal);
    // Chromium may stop consuming an occluded or canceled preview. Native and
    // web buffering together must stay bounded instead of reading the file.
    await vi.waitFor(() => expect(streams[0]!.bytesRead).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(streams[0]!.bytesRead).toBeLessThanOrEqual(3 * 64 * 1024);
    if (method === 'cancel') await body!.cancel();
    else { controller.abort(); await body!.getReader().read().catch(() => undefined); }
    await vi.waitFor(() => expect(streams[0]!.closed).toBe(true));
  } finally { spy.mockRestore(); }
});
