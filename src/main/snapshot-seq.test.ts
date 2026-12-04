/**
 * Snapshot order for the renderer's single commit channel (issue 2026-12-02,
 * follow-up finding 4): every scan carries a sequence taken when it STARTS,
 * so concurrent scans of one project complete in any order but stay ordered.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanProject } from './iris-scanner';

vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'iris-seq-'));
  await fs.mkdir(join(root, '.iris/default/issue'), { recursive: true });
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('snapshotSeq', () => {
  it('increases with the start order of scans, whatever order they finish in', async () => {
    const first = scanProject(root);
    const second = scanProject(root);
    const [a, b] = await Promise.all([first, second]);
    expect(typeof a.snapshotSeq).toBe('number');
    expect(b.snapshotSeq).toBeGreaterThan(a.snapshotSeq!);
    const c = await scanProject(root);
    expect(c.snapshotSeq).toBeGreaterThan(b.snapshotSeq!);
  });
});
