import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearScanCache, scanProject } from './iris-scanner';
import { logger } from './logger';

vi.mock('./logger', () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
const path = '.iris/default/issue/broken.md';
const timestamp = new Date('2026-01-01T00:00:00Z');
let root: string;
async function broken(projectRoot: string) {
  await fs.mkdir(join(projectRoot, '.iris/default/issue'), { recursive: true });
  await fs.writeFile(join(projectRoot, path), '---\ntitle: [invalid\n---\n');
  await fs.utimes(join(projectRoot, path), timestamp, timestamp);
}
beforeEach(async () => {
  clearScanCache();
  vi.mocked(logger.warn).mockClear();
  root = await fs.mkdtemp(join(tmpdir(), 'iris-scan-diagnostics-'));
});
afterEach(async () => { clearScanCache(); await fs.rm(root, { recursive: true, force: true }); });

it('keeps warning deduplication scoped to the project', async () => {
  const a = join(root, 'a');
  const b = join(root, 'b');
  await broken(a);
  await broken(b);
  await scanProject(a);
  await scanProject(a);
  expect(logger.warn).toHaveBeenCalledOnce();
  await scanProject(b);
  expect(logger.warn).toHaveBeenCalledTimes(2);
});

it('releases diagnostics for deleted documents rather than retaining every historical path', async () => {
  await broken(root);
  await scanProject(root);
  await fs.unlink(join(root, path));
  await scanProject(root);
  await broken(root);
  await scanProject(root);
  expect(logger.warn).toHaveBeenCalledTimes(2);
});

it('clears project diagnostics with the project cache on close', async () => {
  await broken(root);
  await scanProject(root);
  clearScanCache(root);
  await scanProject(root);
  expect(logger.warn).toHaveBeenCalledTimes(2);
});
