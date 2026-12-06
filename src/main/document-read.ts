import { promises as fs } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

/** Editor documents are materialized as text and parsed in both processes. */
export const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

function documentSizeError(path: string, maxBytes: number): Error {
  return Object.assign(new Error(`Document exceeds the ${maxBytes}-byte text limit: ${path}`),
    { code: 'DocumentTooLarge' });
}

/** Apply the same UTF-8 byte limit before writing a new editor document. */
export function checkDocumentSize(content: string, path: string, maxBytes = MAX_DOCUMENT_BYTES): void {
  if (Buffer.byteLength(content, 'utf8') > maxBytes) throw documentSizeError(path, maxBytes);
}

/** Reject oversized documents; never return a truncated, apparently editable body. */
export async function readDocumentText(path: string, maxBytes = MAX_DOCUMENT_BYTES): Promise<string> {
  const file = await fs.open(path, 'r');
  const tooLarge = (): Error => documentSizeError(path, maxBytes);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw Object.assign(new Error(`Not a regular file: ${path}`), { code: 'NotAFile' });
    if (stat.size > maxBytes) throw tooLarge();
    const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, maxBytes + 1));
    const decoder = new StringDecoder('utf8');
    const chunks: string[] = [];
    let total = 0;
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, maxBytes - total + 1), null);
      if (bytesRead === 0) break;
      total += bytesRead;
      // A file may grow after stat. Limit reads themselves, not just metadata.
      if (total > maxBytes) throw tooLarge();
      chunks.push(decoder.write(buffer.subarray(0, bytesRead)));
    }
    chunks.push(decoder.end());
    return chunks.join('');
  } finally {
    await file.close();
  }
}
