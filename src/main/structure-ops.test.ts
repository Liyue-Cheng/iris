/**
 * Regression tests for issue 2026-12-02 新建文档扫描不到的潜在问题, follow-up
 * finding 1 (P0): two concurrent moves of same-named documents into one
 * section both passed the "target is free" check and the second `rename`
 * replaced the first — one document was silently lost. The audit saw 4 of 10
 * naturally concurrent pairs lose a file.
 *
 * Fixed by the project structure lock (structure-lock.ts) plus a move that
 * refuses an existing target (no-replace-rename.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectManager } from './project-manager';
import { renameNoReplace, TargetExistsError } from './no-replace-rename';
import { structureBusy, structureLockCount, withStructureLock } from './structure-lock';
import { logger } from './logger';

vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const ISSUE = '.iris/default/issue';

let root: string;
const managers: ProjectManager[] = [];

async function write(rel: string, text: string): Promise<void> {
  const abs = join(root, rel);
  await fs.mkdir(join(abs, '..'), { recursive: true });
  await fs.writeFile(abs, text);
}

async function read(rel: string): Promise<string | null> {
  return fs.readFile(join(root, rel), 'utf8').catch(() => null);
}

async function openManager(): Promise<ProjectManager> {
  const manager = new ProjectManager();
  await manager.open(root);
  managers.push(manager);
  return manager;
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'iris-structure-')));
  await fs.mkdir(join(root, ISSUE, 'dest'), { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const manager of managers.splice(0)) await manager.close();
  await fs.rm(root, { recursive: true, force: true });
});

/** Settle both moves; return outcomes in order. */
async function settle(moves: Array<Promise<unknown>>): Promise<Array<'ok' | string>> {
  const results = await Promise.allSettled(moves);
  return results.map((result) =>
    result.status === 'fulfilled' ? 'ok' : String((result.reason as { code?: string }).code),
  );
}

describe('concurrent same-name moves never overwrite a document', () => {
  it('one move wins, the other is refused, and both contents survive', async () => {
    await write(`${ISSUE}/a/same.md`, 'from a\n');
    await write(`${ISSUE}/b/same.md`, 'from b\n');
    const manager = await openManager();

    const outcomes = await settle([
      manager.moveDoc({ path: `${ISSUE}/a/same.md`, sectionPath: 'dest' }),
      manager.moveDoc({ path: `${ISSUE}/b/same.md`, sectionPath: 'dest' }),
    ]);

    expect(outcomes.sort()).toEqual(['WriteConflict', 'ok']);
    const contents = [
      await read(`${ISSUE}/dest/same.md`),
      await read(`${ISSUE}/a/same.md`),
      await read(`${ISSUE}/b/same.md`),
    ].filter((text): text is string => text !== null);
    expect(contents.sort()).toEqual(['from a\n', 'from b\n']);
  });

  it('holds for ten naturally concurrent pairs (the audit lost 4 of 10)', async () => {
    for (let i = 0; i < 10; i++) {
      await write(`${ISSUE}/a/p${i}.md`, `a${i}\n`);
      await write(`${ISSUE}/b/p${i}.md`, `b${i}\n`);
    }
    const manager = await openManager();

    const moves = [];
    for (let i = 0; i < 10; i++) {
      moves.push(manager.moveDoc({ path: `${ISSUE}/a/p${i}.md`, sectionPath: 'dest' }));
      moves.push(manager.moveDoc({ path: `${ISSUE}/b/p${i}.md`, sectionPath: 'dest' }));
    }
    const outcomes = await settle(moves);

    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(10);
    expect(outcomes.filter((o) => o === 'WriteConflict')).toHaveLength(10);
    for (let i = 0; i < 10; i++) {
      const surviving = [
        await read(`${ISSUE}/dest/p${i}.md`),
        await read(`${ISSUE}/a/p${i}.md`),
        await read(`${ISSUE}/b/p${i}.md`),
      ].filter((text): text is string => text !== null);
      expect(surviving.sort()).toEqual([`a${i}\n`, `b${i}\n`]);
    }
  });

  it('two windows (two managers) on one project share the lock', async () => {
    await write(`${ISSUE}/a/same.md`, 'from a\n');
    await write(`${ISSUE}/b/same.md`, 'from b\n');
    const first = await openManager();
    const second = await openManager();

    const outcomes = await settle([
      first.moveDoc({ path: `${ISSUE}/a/same.md`, sectionPath: 'dest' }),
      second.moveDoc({ path: `${ISSUE}/b/same.md`, sectionPath: 'dest' }),
    ]);

    expect(outcomes.sort()).toEqual(['WriteConflict', 'ok']);
    expect(await read(`${ISSUE}/a/same.md`) ?? await read(`${ISSUE}/b/same.md`)).not.toBeNull();
  });

  it('refuses a target created behind the existence check (agent / sync tool)', async () => {
    await write(`${ISSUE}/a/same.md`, 'mine\n');
    const manager = await openManager();
    // Simulate an outside writer landing between the check and the move.
    const realLink = fs.link.bind(fs);
    vi.spyOn(fs, 'link').mockImplementationOnce(async (from, to) => {
      await fs.writeFile(to, 'theirs\n');
      return realLink(from, to);
    });

    await expect(
      manager.moveDoc({ path: `${ISSUE}/a/same.md`, sectionPath: 'dest' }),
    ).rejects.toMatchObject({ code: 'WriteConflict' });
    expect(await read(`${ISSUE}/dest/same.md`)).toBe('theirs\n');
    expect(await read(`${ISSUE}/a/same.md`)).toBe('mine\n');
  });

  it('moves the companion folder and refuses a companion that appeared at the target', async () => {
    await write(`${ISSUE}/a/doc.md`, 'doc\n');
    await write(`${ISSUE}/a/doc.assets/pic.png`, 'png');
    const manager = await openManager();
    await expect(
      manager.moveDoc({ path: `${ISSUE}/a/doc.md`, sectionPath: 'dest' }),
    ).resolves.toEqual({ moves: [{ from: `${ISSUE}/a/doc.md`, to: `${ISSUE}/dest/doc.md` }] });
    expect(await read(`${ISSUE}/dest/doc.assets/pic.png`)).toBe('png');
    expect(await read(`${ISSUE}/a/doc.md`)).toBeNull();

    await write(`${ISSUE}/b/x.md`, 'x\n');
    await write(`${ISSUE}/b/x.assets/one.txt`, 'one');
    await write(`${ISSUE}/dest/x.assets/other.txt`, 'other');
    await expect(
      manager.moveDoc({ path: `${ISSUE}/b/x.md`, sectionPath: 'dest' }),
    ).rejects.toMatchObject({ code: 'WriteConflict' });
    expect(await read(`${ISSUE}/b/x.md`)).toBe('x\n');
    expect(await read(`${ISSUE}/b/x.assets/one.txt`)).toBe('one');
    expect(await read(`${ISSUE}/dest/x.assets/other.txt`)).toBe('other');
  });

  it('a save queued behind a move of the same doc cannot recreate the old path', async () => {
    await write(`${ISSUE}/a/doc.md`, 'v1\n');
    const manager = await openManager();

    const [moved, saved] = await Promise.allSettled([
      manager.moveDoc({ path: `${ISSUE}/a/doc.md`, sectionPath: 'dest' }),
      manager.writeDoc(`${ISSUE}/a/doc.md`, 'v2\n', 'v1\n'),
    ]);

    expect(moved.status).toBe('fulfilled');
    expect(saved).toMatchObject({ status: 'rejected', reason: { code: 'WriteConflict' } });
    expect(await read(`${ISSUE}/a/doc.md`)).toBeNull();
    expect(await read(`${ISSUE}/dest/doc.md`)).toBe('v1\n');
  });
});

describe('watcher reconciliation diagnostics', () => {
  it("a scan right after Iris's own move is not reported as a missed watcher event", async () => {
    await write(`${ISSUE}/a/doc.md`, 'doc');
    const manager = await openManager();
    await manager.scan();
    vi.mocked(logger.info).mockClear();
    await manager.moveDoc({ path: `${ISSUE}/a/doc.md`, sectionPath: 'dest' });
    const result = await manager.scan();
    expect(result.workspaces[0]!.docs.map((doc) => doc.path)).toContain(`${ISSUE}/dest/doc.md`);
    const reported = vi.mocked(logger.info).mock.calls.filter(([, message]) =>
      String(message).includes('no watcher event reported'));
    expect(reported).toEqual([]);
  });
});

describe('renameNoReplace', () => {
  it('moves a file and refuses an existing target, leaving both untouched', async () => {
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    await fs.writeFile(a, 'a');
    await expect(renameNoReplace(a, b)).resolves.toBe('link');
    expect(await fs.readFile(b, 'utf8')).toBe('a');
    await expect(fs.access(a)).rejects.toThrow();

    await fs.writeFile(a, 'new a');
    await expect(renameNoReplace(a, b)).rejects.toBeInstanceOf(TargetExistsError);
    expect(await fs.readFile(a, 'utf8')).toBe('new a');
    expect(await fs.readFile(b, 'utf8')).toBe('a');
  });

  it('falls back to a checked rename where hard links are unavailable', async () => {
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    await fs.writeFile(a, 'a');
    const unsupported = Object.assign(new Error('no links here'), { code: 'EXDEV' });
    vi.spyOn(fs, 'link').mockRejectedValue(unsupported);

    await expect(renameNoReplace(a, b)).resolves.toBe('rename');
    expect(await fs.readFile(b, 'utf8')).toBe('a');

    await fs.writeFile(a, 'again');
    await expect(renameNoReplace(a, b)).rejects.toBeInstanceOf(TargetExistsError);
    expect(await fs.readFile(b, 'utf8')).toBe('a');
  });

  it('keeps the source when the source name cannot be removed', async () => {
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    await fs.writeFile(a, 'a');
    vi.spyOn(fs, 'unlink').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));

    await expect(renameNoReplace(a, b)).rejects.toMatchObject({ code: 'EBUSY' });
    expect(await fs.readFile(a, 'utf8')).toBe('a');
    await expect(fs.access(b)).rejects.toThrow();
  });
});

describe('withStructureLock', () => {
  it('runs one project at a time, FIFO, and frees the key afterwards', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const first = withStructureLock(root, async () => {
      order.push('first:start');
      await new Promise<void>((done) => {
        releaseFirst = done;
      });
      order.push('first:end');
    });
    const second = withStructureLock(root, async () => {
      order.push('second');
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(['first:start']);
    expect(structureBusy(root)).toBe(true);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(['first:start', 'first:end', 'second']);
    expect(structureLockCount()).toBe(0);
    expect(structureBusy(root)).toBe(false);
  });

  it('a failing operation releases the lock', async () => {
    await expect(withStructureLock(root, async () => {
      throw new Error('boom');
    })).rejects.toThrow('boom');
    await expect(withStructureLock(root, async () => 'next')).resolves.toBe('next');
  });

  it('different projects do not wait for each other', async () => {
    const other = await fs.mkdtemp(join(tmpdir(), 'iris-structure-other-'));
    try {
      let release!: () => void;
      const held = withStructureLock(root, () => new Promise<void>((done) => {
        release = done;
      }));
      await expect(withStructureLock(other, async () => 'free')).resolves.toBe('free');
      release();
      await held;
    } finally {
      await fs.rm(other, { recursive: true, force: true });
    }
  });
});
