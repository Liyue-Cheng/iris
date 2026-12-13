import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { createTempDataDir, removeTempDataDir } from './persistence';
import { QuickAccessError, QuickAccessManager } from './quick-access-manager';

let root: string;
let manager: QuickAccessManager;

beforeEach(async () => {
  root = await createTempDataDir('iris-external-');
  await fs.mkdir(join(root, '.iris', 'default', 'issue'), { recursive: true });
  manager = new QuickAccessManager();
});

afterEach(async () => {
  await removeTempDataDir(root).catch(() => {});
});

describe('QuickAccessManager', () => {
  it('parses comments, BOM, relative paths, duplicates, and missing targets without losing lines', async () => {
    await fs.mkdir(join(root, 'shared'));
    await fs.writeFile(join(root, 'shared', 'spec.txt'), 'spec', 'utf8');
    await fs.writeFile(
      join(root, '.iris', 'default', 'quick-access.txt'),
      '\uFEFF# references\r\nshared/spec.txt\r\nshared/spec.txt\r\nmissing.txt\r\n',
      'utf8',
    );

    const inventory = await manager.list(root, '.iris/default');

    expect(inventory.exists).toBe(true);
    expect(inventory.entries).toHaveLength(2);
    expect(inventory.entries[0]).toMatchObject({
      storedPath: 'shared/spec.txt',
      name: 'spec.txt',
      kind: 'file',
      exists: true,
      line: 1,
      error: null,
    });
    expect(inventory.entries[1]).toMatchObject({
      storedPath: 'missing.txt',
      exists: false,
      line: 3,
      error: 'missing',
    });
  });

  it('adds portable paths idempotently and removes only the exact current line', async () => {
    const target = join(root, 'reference.txt');
    await fs.writeFile(target, 'reference', 'utf8');
    await fs.writeFile(join(root, '.iris', 'default', 'quick-access.txt'), '# keep\n\n', 'utf8');

    const added = await manager.add(root, '.iris/default', target);
    const duplicate = await manager.add(root, '.iris/default', target);
    expect(duplicate.line).toBe(added.line);
    expect(await fs.readFile(join(root, '.iris', 'default', 'quick-access.txt'), 'utf8')).toBe(
      '# keep\n\nreference.txt\n',
    );

    await manager.remove(root, {
      workspacePath: '.iris/default',
      storedPath: added.storedPath,
      line: added.line,
    });
    expect(await fs.readFile(join(root, '.iris', 'default', 'quick-access.txt'), 'utf8')).toBe('# keep\n\n');
  });

  it('unpins a duplicated target once and preserves the BOM, comments and mixed endings', async () => {
    const manifest = join(root, '.iris/default/quick-access.txt');
    await fs.writeFile(manifest, '\uFEFFdist\r\n# comment\n./dist\r\n\nother');
    await manager.remove(root, { workspacePath: '.iris/default', line: 0, storedPath: 'dist' });
    expect(await fs.readFile(manifest, 'utf8')).toBe('\uFEFF# comment\n\nother');
  });

  it('detects stale remove/open identities after an external edit', async () => {
    const target = join(root, 'reference.txt');
    await fs.writeFile(target, 'reference', 'utf8');
    const entry = await manager.add(root, '.iris/default', target);
    await fs.writeFile(join(root, '.iris', 'default', 'quick-access.txt'), `# shifted\n${entry.storedPath}\n`, 'utf8');

    await expect(manager.remove(root, {
      workspacePath: '.iris/default',
      storedPath: entry.storedPath,
      line: entry.line,
    })).rejects.toMatchObject({ code: 'WriteConflict' } satisfies Partial<QuickAccessError>);

    await expect(manager.resolve(root, {
      workspacePath: '.iris/default',
      storedPath: entry.storedPath,
      line: entry.line,
    })).rejects.toMatchObject({ code: 'WriteConflict' } satisfies Partial<QuickAccessError>);
  });

  it('keeps missing manifests as an empty optional projection', async () => {
    await expect(manager.list(root, '.iris/default')).resolves.toMatchObject({
      exists: false,
      entries: [],
      diagnostics: [],
    });
  });

  it('round-trips the workspace itself and paths that look like comments', async () => {
    const workspace = join(root, '.iris', 'default');
    const target = join(root, '#reference.txt');
    await fs.writeFile(target, 'reference', 'utf8');

    const self = await manager.add(root, '.iris/default', workspace);
    const file = await manager.add(root, '.iris/default', target);

    expect(self.storedPath).toBe('.iris/default');
    expect(file.storedPath).toBe('./#reference.txt');
    expect((await manager.list(root, '.iris/default')).entries).toEqual([self, file]);
    await manager.remove(root, { workspacePath: '.iris/default', storedPath: file.storedPath, line: file.line });
    expect(await fs.readFile(target, 'utf8')).toBe('reference');
  });

  describe('move', () => {
    const manifest = (): string => join(root, '.iris', 'default', 'quick-access.txt');
    const id = (storedPath: string, line: number) => ({ workspacePath: '.iris/default', storedPath, line });

    it('moves entry lines only, keeping comments, blanks, BOM, CRLF and the final newline', async () => {
      await fs.writeFile(
        manifest(),
        '﻿# header\r\na.txt\r\n\r\n# group\r\nb.txt\r\nc.txt\r\n',
        'utf8',
      );

      await manager.move(root, { source: id('c.txt', 5), target: id('a.txt', 1), placement: 'before' });

      expect(await fs.readFile(manifest(), 'utf8')).toBe(
        '﻿# header\r\nc.txt\r\n\r\n# group\r\na.txt\r\nb.txt\r\n',
      );
    });

    it('moves an entry after the anchor and keeps a missing final newline', async () => {
      await fs.writeFile(manifest(), 'a.txt\nmissing.txt\nb.txt', 'utf8');

      await manager.move(root, { source: id('a.txt', 0), target: id('b.txt', 2), placement: 'after' });

      expect(await fs.readFile(manifest(), 'utf8')).toBe('missing.txt\nb.txt\na.txt');
    });

    it('does not rewrite the file for a no-op move', async () => {
      await fs.writeFile(manifest(), 'a.txt\r\nb.txt\n', 'utf8');

      await manager.move(root, { source: id('a.txt', 0), target: id('b.txt', 1), placement: 'before' });

      expect(await fs.readFile(manifest(), 'utf8')).toBe('a.txt\r\nb.txt\n');
    });

    it('refuses stale source or anchor identities without writing', async () => {
      await fs.writeFile(manifest(), 'a.txt\nb.txt\n', 'utf8');
      const before = await fs.readFile(manifest(), 'utf8');

      await expect(
        manager.move(root, { source: id('a.txt', 1), target: id('b.txt', 0), placement: 'after' }),
      ).rejects.toMatchObject({ code: 'WriteConflict' });
      await expect(
        manager.move(root, { source: id('a.txt', 0), target: id('# b.txt', 1), placement: 'after' }),
      ).rejects.toMatchObject({ code: 'WriteConflict' });
      expect(await fs.readFile(manifest(), 'utf8')).toBe(before);
    });
  });

  describe('listDir', () => {
    let shared: string;
    let entry: { workspacePath: string; storedPath: string; line: number };

    beforeEach(async () => {
      shared = join(root, 'shared');
      await fs.mkdir(join(shared, 'zeta'), { recursive: true });
      await fs.mkdir(join(shared, 'Alpha'));
      await fs.writeFile(join(shared, 'file10.txt'), '', 'utf8');
      await fs.writeFile(join(shared, 'file2.txt'), '', 'utf8');
      await fs.writeFile(join(shared, 'zeta', 'inner.md'), '', 'utf8');
      await fs.writeFile(join(root, 'secret.txt'), 'secret', 'utf8');
      const added = await manager.add(root, '.iris/default', shared);
      entry = { workspacePath: '.iris/default', storedPath: added.storedPath, line: added.line };
    });

    it('lists one level, directories first in natural name order', async () => {
      const listing = await manager.listDir(root, { ...entry, childPath: '' });

      expect(listing.children.map((child) => [child.name, child.kind])).toEqual([
        ['Alpha', 'directory'],
        ['zeta', 'directory'],
        ['file2.txt', 'file'],
        ['file10.txt', 'file'],
      ]);
      expect(listing).toMatchObject({ total: 4, truncated: false });

      const nested = await manager.listDir(root, { ...entry, childPath: 'zeta' });
      expect(nested.children).toEqual([
        expect.objectContaining({ name: 'inner.md', childPath: 'zeta/inner.md', kind: 'file' }),
      ]);
    });

    it('truncates large levels and reports the full count', async () => {
      const listing = await manager.listDir(root, { ...entry, childPath: '' }, 3);

      expect(listing.children).toHaveLength(3);
      expect(listing).toMatchObject({ total: 4, truncated: true });
    });

    it('refuses paths outside the registered directory', async () => {
      for (const childPath of ['..', '../secret.txt', 'zeta/../..', 'C:', '/etc', 'zeta\\..\\..', 'a//b']) {
        await expect(manager.listDir(root, { ...entry, childPath })).rejects.toMatchObject({
          code: 'InvalidPayload',
        });
      }
      await expect(
        manager.listDir(root, { ...entry, storedPath: '../elsewhere', childPath: '' }),
      ).rejects.toMatchObject({ code: 'WriteConflict' });
    });

    it('refuses symlinks that leave the registered directory', async () => {
      const outside = join(root, 'outside');
      await fs.mkdir(outside);
      try {
        await fs.symlink(outside, join(shared, 'escape'), 'junction');
      } catch {
        return; // Symlink creation can be unavailable on locked-down Windows hosts.
      }

      await expect(manager.listDir(root, { ...entry, childPath: 'escape' })).rejects.toMatchObject({
        code: 'InvalidPayload',
      });
    });

    it('reports unreadable or deleted folders as errors', async () => {
      await expect(manager.listDir(root, { ...entry, childPath: 'gone' })).rejects.toMatchObject({
        code: 'NotFound',
      });
      await expect(manager.listDir(root, { ...entry, childPath: 'file2.txt' })).rejects.toMatchObject({
        code: 'InvalidPayload',
      });
    });
  });
});
