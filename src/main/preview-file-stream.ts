import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';

const CHUNK_BYTES = 64 * 1024;

/** Keep preview assets out of the shared main-process heap. Both the native
 * stream and web-stream adapter have byte-based bounds, including slow readers. */
export async function previewFileStream(path: string, maxBytes: number, signal: AbortSignal): Promise<ReadableStream | null> {
  const file = await open(path, 'r');
  let streamOwnsFile = false;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('Preview file exceeds its size limit');
    if (stat.size === 0) return null;
    // Bound the read to the validated snapshot even if the file keeps growing.
    const stream = file.createReadStream({ start: 0, end: stat.size - 1, highWaterMark: CHUNK_BYTES });
    streamOwnsFile = true;
    const body = Readable.toWeb(stream, {
      strategy: { highWaterMark: CHUNK_BYTES, size: (chunk: Uint8Array) => chunk.byteLength },
    });
    const abort = (): void => { stream.destroy(); };
    stream.once('close', () => signal.removeEventListener('abort', abort));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    return body as ReadableStream;
  } finally {
    if (!streamOwnsFile) await file.close();
  }
}
