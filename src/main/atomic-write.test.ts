import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTempDataDir, JsonStore, removeTempDataDir } from './persistence';
import {
  rotateFileOnce,
  rotatedFilePath,
  siblingTempPath,
  writeFileAtomic,
} from './atomic-write';

describe('atomic file paths', () => {
  let root: string;

  beforeEach(async () => {
    root = await createTempDataDir('iris-atomic-write-');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeTempDataDir(root);
  });

  it('keeps the target name and uses tmp as the final extension', () => {
    const target = join(root, 'settings.json');
    const paths = Array.from({ length: 1_000 }, () => siblingTempPath(target));

    expect(new Set(paths)).toHaveLength(paths.length);
    for (const path of paths) {
      expect(basename(path)).toMatch(/^settings\.json\.\d+\.[0-9a-f-]{36}\.tmp$/u);
    }
  });

  it('keeps the semantic extension last for rotated files', () => {
    expect(rotatedFilePath(join(root, 'main-debug.log'))).toBe(join(root, 'main-debug.1.log'));
    expect(rotatedFilePath(join(root, 'diagnostics'), 2)).toBe(join(root, 'diagnostics.2'));
  });

  it('rotates on disk while replacing the previous generation', async () => {
    const target = join(root, 'main-debug.log');
    const rotated = join(root, 'main-debug.1.log');
    await fs.writeFile(target, 'current', 'utf8');
    await fs.writeFile(rotated, 'previous', 'utf8');

    expect(rotateFileOnce(target)).toBe(rotated);

    expect(await fs.readFile(rotated, 'utf8')).toBe('current');
    await expect(fs.access(target)).rejects.toThrow();
  });

  it('replaces the target and removes the temporary file after success', async () => {
    const target = join(root, '文档.md');
    await fs.writeFile(target, 'old', 'utf8');

    await writeFileAtomic(target, 'new');

    expect(await fs.readFile(target, 'utf8')).toBe('new');
    expect((await fs.readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('keeps the target intact and cleans only its own temp file when replacement fails', async () => {
    const target = join(root, 'settings.json');
    await fs.writeFile(target, 'old', 'utf8');
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('simulated replacement failure'));

    await expect(writeFileAtomic(target, 'new')).rejects.toThrow('simulated replacement failure');

    expect(await fs.readFile(target, 'utf8')).toBe('old');
    expect((await fs.readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('publishes a new file without overwriting a late creator', async () => {
    const target = join(root, 'guide.md');
    await expect(writeFileAtomic(target, 'replacement', {
      createOnly: true,
      beforeReplace: () => fs.writeFile(target, 'concurrent creation'),
    })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readFile(target, 'utf8')).toBe('concurrent creation');
    expect(await fs.readdir(root)).toEqual(['guide.md']);
  });

  it('falls back to exclusive creation on volumes without links, including a racing writer', async () => {
    vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('no links'), { code: 'ENOTSUP' }));
    const target = join(root, 'guide.md');
    await writeFileAtomic(target, 'first', { createOnly: true });
    await expect(writeFileAtomic(target, 'second', { createOnly: true })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readFile(target, 'utf8')).toBe('first');
    expect(await fs.readdir(root)).toEqual(['guide.md']);
  });

  it('retries only cleanup after publishing a guide', async () => {
    const target = join(root, 'guide.md');
    const link = vi.spyOn(fs, 'link');
    const unlink = vi.spyOn(fs, 'unlink').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    const validateBeforeReplace = vi.fn(async () => {});
    await writeFileAtomic(target, 'first', { createOnly: true, validateBeforeReplace });
    expect(link).toHaveBeenCalledOnce();
    expect(validateBeforeReplace).toHaveBeenCalledOnce();
    expect(unlink).toHaveBeenCalledTimes(2);
    expect(await fs.readdir(root)).toEqual(['guide.md']);
    expect(await fs.readFile(target, 'utf8')).toBe('first');
  });

  it('creates collision-free sibling files for concurrent writes', async () => {
    const targets = Array.from({ length: 32 }, (_, index) => join(root, `file-${index}.md`));

    await Promise.all(targets.map((target, index) => writeFileAtomic(target, `value-${index}`)));

    await expect(Promise.all(targets.map((target) => fs.readFile(target, 'utf8')))).resolves.toEqual(
      targets.map((_, index) => `value-${index}`),
    );
    expect((await fs.readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it.runIf(process.platform === 'win32')('recovers from transient replacement locks without repeating backup preparation', async () => {
    const target = join(root, 'settings.json');
    await fs.writeFile(target, 'old', 'utf8');
    const rename = vi.spyOn(fs, 'rename')
      .mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EPERM' }))
      .mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    const beforeReplace = vi.fn(async () => {
      expect(await fs.readFile(target, 'utf8')).toBe('old');
    });

    await writeFileAtomic(target, 'new', { beforeReplace });

    expect(rename).toHaveBeenCalledTimes(3);
    expect(beforeReplace).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(target, 'utf8')).toBe('new');
    expect((await fs.readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it.runIf(process.platform === 'win32')('bounds retries and preserves the target when replacement stays denied', async () => {
    const target = join(root, 'settings.json');
    await fs.writeFile(target, 'old', 'utf8');
    const error = Object.assign(new Error('access denied'), { code: 'EACCES' });
    const rename = vi.spyOn(fs, 'rename').mockRejectedValue(error);

    await expect(writeFileAtomic(target, 'new')).rejects.toBe(error);

    expect(rename).toHaveBeenCalledTimes(5);
    expect(await fs.readFile(target, 'utf8')).toBe('old');
    expect((await fs.readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it.runIf(process.platform === 'win32')('revalidates after a replacement lock instead of overwriting an external edit during retry', async () => {
    const target = join(root, 'reference.md');
    await fs.writeFile(target, 'original');
    const rename = vi.spyOn(fs, 'rename').mockImplementationOnce(async () => {
      await fs.writeFile(target, 'external edit');
      throw Object.assign(new Error('locked'), { code: 'EPERM' });
    });
    const validateBeforeReplace = vi.fn(async () => {
      if (await fs.readFile(target, 'utf8') !== 'original') throw new Error('content changed');
    });
    await expect(writeFileAtomic(target, 'rewritten', { validateBeforeReplace })).rejects.toThrow('content changed');
    expect(validateBeforeReplace).toHaveBeenCalledTimes(2);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(target, 'utf8')).toBe('external edit');
    expect((await fs.readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('preserves a backup that can recover a corrupted user settings file', async () => {
    const target = join(root, 'settings.json');
    await fs.writeFile(target, JSON.stringify({ value: 'durable' }), 'utf8');
    const store = new JsonStore<{ value: string }>(target, 0);
    store.set({ value: 'new' });
    await store.flush();
    await fs.writeFile(target, '{broken', 'utf8');

    const recovered = await new JsonStore<{ value: string }>(target).load({ value: 'default' });

    expect(recovered).toEqual({ value: { value: 'durable' }, source: 'bak' });
    expect((await fs.readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
