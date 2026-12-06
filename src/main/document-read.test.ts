import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAX_DOCUMENT_BYTES, readDocumentText } from './document-read';
import { clearScanCache, MAX_RAW_TREE_DEPTH, MAX_RAW_TREE_ENTRIES, scanProject, scanRawTree } from './iris-scanner';
import { ProjectManager } from './project-manager';
import { AssetManager } from './asset-manager';

vi.mock('./logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'iris-document-bounds-'));
  await fs.mkdir(join(root, '.iris/default/issue'), { recursive: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  clearScanCache(root);
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

it('preserves UTF-8 characters split across read chunks', async () => {
  const text = 'a'.repeat(65535) + '中文正文';
  const path = join(root, 'utf8.md');
  await fs.writeFile(path, text);
  expect(await readDocumentText(path)).toBe(text);
});

it('bounds the actual read when a document grows after stat and closes its handle', async () => {
  const close = vi.fn(async () => {});
  const read = vi.fn(async (buffer: Buffer, _offset: number, length: number) => {
    buffer.fill(65, 0, length);
    return { bytesRead: length, buffer };
  });
  vi.spyOn(fs, 'open').mockResolvedValue({
    stat: async () => ({ size: 0, isFile: () => true }), read, close,
  } as unknown as Awaited<ReturnType<typeof fs.open>>);
  await expect(readDocumentText('growing.md', 3)).rejects.toMatchObject({ code: 'DocumentTooLarge' });
  expect(read).toHaveBeenCalledOnce();
  expect(read.mock.calls[0]![2]).toBe(4);
  expect(close).toHaveBeenCalledOnce();
});

it('keeps oversized documents visible with an incomplete scan and refuses partial editor/asset reads', async () => {
  const rel = '.iris/default/issue/large.md';
  const path = join(root, rel);
  await fs.writeFile(path, '# oversized');
  await fs.truncate(path, MAX_DOCUMENT_BYTES + 1);
  const scan = await scanProject(root);
  expect(scan.workspaces[0]!.docs.map((doc) => doc.path)).toContain(rel);
  expect(scan.completeness).toEqual({ complete: false, issues: [{ path: rel, code: 'DocumentTooLarge' }] });
  await expect(readDocumentText(path)).rejects.toMatchObject({ code: 'DocumentTooLarge' });
  const manager = new ProjectManager();
  try {
    await manager.open(root);
    await expect(manager.readDoc(rel)).rejects.toMatchObject({ code: 'ReadFailed', message: expect.stringContaining('text limit') });
    await expect(new AssetManager().list(root, rel)).rejects.toMatchObject({ code: 'ReadFailed', message: expect.stringContaining('text limit') });
  } finally { await manager.close(); }
  expect((await fs.stat(path)).size).toBe(MAX_DOCUMENT_BYTES + 1);
});

it('limits document read concurrency across directories to four', async () => {
  for (let index = 0; index < 12; index++) {
    const dir = join(root, `.iris/default/issue/section-${index}`);
    await fs.mkdir(dir);
    await fs.writeFile(join(dir, 'doc.md'), '# hello');
  }
  const open = fs.open.bind(fs);
  let active = 0;
  let peak = 0;
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const file = await open(...args);
    active++;
    peak = Math.max(peak, active);
    const close = file.close.bind(file);
    vi.spyOn(file, 'close').mockImplementation(async () => { try { await close(); } finally { active--; } });
    return file;
  });
  const scan = await scanProject(root);
  expect(scan.workspaces[0]!.docs).toHaveLength(12);
  expect(peak).toBeGreaterThan(0);
  expect(peak).toBeLessThanOrEqual(4);
  expect(active).toBe(0);
});

it('rejects overly deep raw trees instead of returning a partial tree', async () => {
  let opened = 0;
  vi.spyOn(fs, 'opendir').mockImplementation(async () => {
    opened++;
    return {
      async *[Symbol.asyncIterator]() { yield { name: 'nested', isDirectory: () => true, isFile: () => false }; },
    } as unknown as Awaited<ReturnType<typeof fs.opendir>>;
  });
  await expect(scanRawTree(root)).rejects.toMatchObject({ code: 'TreeTooLarge' });
  expect(opened).toBe(MAX_RAW_TREE_DEPTH + 1);
});

it('stops reading a huge directory at the raw-tree entry limit', async () => {
  let enumerated = 0;
  vi.spyOn(fs, 'opendir').mockResolvedValue({
    async *[Symbol.asyncIterator]() {
      for (let index = 0; index < MAX_RAW_TREE_ENTRIES * 2; index++) {
        enumerated++;
        yield { name: `file-${index}`, isDirectory: () => false, isFile: () => true };
      }
    },
  } as unknown as Awaited<ReturnType<typeof fs.opendir>>);
  await expect(scanRawTree(root)).rejects.toMatchObject({ code: 'TreeTooLarge' });
  expect(enumerated).toBe(MAX_RAW_TREE_ENTRIES);
});
