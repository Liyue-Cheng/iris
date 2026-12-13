import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { AssetManager } from './asset-manager';
import { ProjectManager } from './project-manager';
import { createTempDataDir, removeTempDataDir } from './persistence';

const docPath = '.iris/default/issue/测试 文档.md';
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

let dir: string;
let assets: AssetManager;

beforeEach(async () => {
  dir = await createTempDataDir('iris-assets-');
  await fs.mkdir(join(dir, '.iris', 'default', 'issue'), { recursive: true });
  await fs.writeFile(join(dir, docPath), '---\ntitle: assets\n---\n', 'utf8');
  assets = new AssetManager();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTempDataDir(dir).catch(() => {});
});

describe('AssetManager', () => {
  it.each(['artifacts.txt', 'Artifacts.TXT', '.artifacts-.txt'])('reserves the missing index when importing %s', async name => {
    const file = { docPath, name, mimeType: 'text/plain', bytes: Buffer.from('output.md\n') };
    const first = await assets.import(dir, file);
    expect(first.name.toLowerCase()).toBe('artifacts-2.txt');
    expect((await assets.import(dir, file)).name.toLowerCase()).toBe('artifacts-3.txt');
    const listing = await assets.list(dir, docPath);
    expect(listing.artifacts).toEqual([]);
    expect(listing.assets).toHaveLength(2);
    expect(await assets.managedFileCount(dir, docPath)).toBe(2);
    expect(await fs.readFile(join(dir, first.path))).toEqual(file.bytes);
    await expect(fs.stat(join(dir, listing.directoryPath, 'artifacts.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('continues listing when an enumerated file disappears and preserves its missing reference', async () => {
    const assetDir = join(dir, '.iris/default/issue/测试 文档.assets');
    await fs.mkdir(assetDir);
    await fs.writeFile(join(assetDir, 'a.png'), png);
    await fs.writeFile(join(assetDir, 'b.png'), png);
    await fs.writeFile(join(dir, docPath), '![removed](./测试%20文档.assets/a.png)');
    const stat = fs.stat.bind(fs);
    let removed = false;
    vi.spyOn(fs, 'stat').mockImplementation(async (...args: Parameters<typeof fs.stat>) => {
      if (String(args[0]) === join(assetDir, 'a.png') && !removed) {
        removed = true;
        await fs.unlink(join(assetDir, 'a.png'));
      }
      return stat(...args);
    });

    const inventory = await assets.list(dir, docPath);
    expect(removed).toBe(true);
    expect(inventory.assets).toEqual([
      expect.objectContaining({ name: 'a.png', exists: false, referenceCount: 1 }),
      expect.objectContaining({ name: 'b.png', exists: true }),
    ]);
  });

  it('reads an imported image from its persisted encoded Markdown URL after reopening', async () => {
    const imported = await assets.import(dir, {
      docPath, name: '图片.png', mimeType: 'image/png', bytes: png,
    });
    const markdown = `![1.00](${imported.markdownUrl})\n`;
    await fs.writeFile(join(dir, docPath), markdown, 'utf8');
    const manager = new ProjectManager();
    try {
      await manager.open(dir);
      expect((await manager.readDoc(docPath)).body).toBe(markdown);
      await expect(manager.readDocImage(docPath, imported.markdownUrl)).resolves.toEqual({
        dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}`, error: null,
      });
    } finally {
      await manager.close();
    }
  });

  it('accepts a project root alias while checking document containment by real path', async () => {
    const alias = join(dir, 'project-alias');
    await fs.symlink(dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const imported = await assets.import(alias, { docPath, name: 'image.png', mimeType: 'image/png', bytes: png });
    expect((await assets.list(alias, docPath)).assets[0]?.path).toBe(imported.path);
  });

  it('rejects a document reached through a directory link outside the project', async () => {
    const outside = await createTempDataDir('iris-assets-outside-');
    try {
      await fs.writeFile(join(outside, 'outside.md'), 'outside');
      await fs.symlink(outside, join(dir, '.iris', 'default', 'issue', 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
      await expect(assets.import(dir, {
        docPath: '.iris/default/issue/escape/outside.md', name: 'image.png', mimeType: 'image/png', bytes: png,
      })).rejects.toMatchObject({ code: 'InvalidPayload' });
    } finally {
      await removeTempDataDir(outside);
    }
  });

  it('imports with the original readable name and allocates a simple unique suffix', async () => {
    const first = await assets.import(dir, {
      docPath,
      name: '流程 图.png',
      mimeType: 'image/png',
      bytes: png,
    });
    const duplicate = await assets.import(dir, {
      docPath,
      name: 'renamed.png',
      mimeType: 'image/png',
      bytes: png,
    });

    expect(first.path).toMatch(/测试 文档\.assets\/流程-图\.png$/u);
    expect(first.markdownUrl).toContain('%E6%B5%8B%E8%AF%95%20%E6%96%87%E6%A1%A3.assets');
    expect(duplicate.path).toMatch(/测试 文档\.assets\/renamed\.png$/u);
    expect(duplicate.path).not.toBe(first.path);

    const inventory = await assets.list(dir, docPath);
    expect(inventory.assets).toHaveLength(2);
  });

  it('audits inline and reference-style links without treating Markdown links as assets', async () => {
    const imported = await assets.import(dir, {
      docPath,
      name: 'diagram.png',
      mimeType: 'image/png',
      bytes: png,
    });
    await fs.mkdir(join(dir, 'build'), { recursive: true });
    await fs.writeFile(join(dir, 'build', 'legacy.png'), png);
    await fs.writeFile(
      join(dir, docPath),
      [
        `![one](${imported.markdownUrl})`,
        `![two][diagram]`,
        '',
        `[diagram]: ${imported.markdownUrl}`,
        `![missing](./%E6%B5%8B%E8%AF%95%20%E6%96%87%E6%A1%A3.assets/missing.png)`,
        `![legacy](../../build/legacy.png)`,
        `[other](./other.md)`,
      ].join('\n'),
      'utf8',
    );

    const inventory = await assets.list(dir, docPath);
    expect(inventory.assets).toHaveLength(2);
    expect(inventory.assets.find((asset) => asset.path === imported.path)).toMatchObject({ exists: true, referenceCount: 2 });
    expect(inventory.assets.find((asset) => asset.path === imported.path)?.referenceCount).toBe(2);
    expect(inventory.assets.some((asset) => asset.name === 'other.md')).toBe(false);
  });

  it('counts src/href references from an HTML document', async () => {
    const htmlPath = '.iris/default/report/页面.html';
    await fs.mkdir(join(dir, '.iris', 'default', 'report'), { recursive: true });
    await fs.writeFile(join(dir, htmlPath), '<html><head></head><body></body></html>', 'utf8');
    const imported = await assets.import(dir, {
      docPath: htmlPath,
      name: 'chart.png',
      mimeType: 'image/png',
      bytes: png,
    });
    expect(imported.path).toBe('.iris/default/report/页面.assets/chart.png');
    await fs.writeFile(
      join(dir, htmlPath),
      `<html><head></head><body><img src="${imported.markdownUrl}"><a href="${imported.markdownUrl}">x</a><!-- <img src="${imported.markdownUrl}"> --></body></html>`,
      'utf8',
    );

    const inventory = await assets.list(dir, htmlPath);
    expect(inventory.assets).toEqual([
      expect.objectContaining({ path: imported.path, exists: true, referenceCount: 2, kind: 'image' }),
    ]);
  });

  it('stores external file and directory associations in artifacts.txt without treating the index as an asset', async () => {
    const external = join(dir, 'release.zip');
    const folder = join(dir, 'html-output');
    await fs.writeFile(external, 'zip placeholder', 'utf8');
    await fs.mkdir(folder);

    const first = await assets.addArtifact(dir, docPath, external);
    const second = await assets.addArtifact(dir, docPath, folder);
    await assets.addArtifact(dir, docPath, external);

    expect(first).toMatchObject({ name: 'release.zip', kind: 'file', exists: true });
    expect(second).toMatchObject({ name: 'html-output', kind: 'directory', exists: true });
    const manifestPath = join(dir, '.iris', 'default', 'issue', '测试 文档.assets', 'artifacts.txt');
    // Both manifests share the project root.
    expect(await fs.readFile(manifestPath, 'utf8')).toBe('release.zip\nhtml-output\n');

    const inventory = await assets.list(dir, docPath);
    expect(inventory.assets).toHaveLength(0);
    expect(inventory.artifacts).toHaveLength(2);
    expect(inventory.artifacts.map((entry) => entry.name)).toEqual(['release.zip', 'html-output']);

    await fs.rm(external);
    const missing = await assets.list(dir, docPath);
    expect(missing.artifacts.find((entry) => entry.name === 'release.zip')).toMatchObject({ exists: false, kind: null });

    await assets.removeArtifact(dir, docPath, first.path);
    expect(await fs.access(folder)).toBeUndefined();
    expect((await assets.list(dir, docPath)).artifacts).toHaveLength(1);
  });

  it('resolves artifacts.txt entries from the project root across document types', async () => {
    const linksDir = join(dir, '.iris', 'default', 'issue', '测试 文档.assets');
    await fs.mkdir(join(dir, '.iris', 'default', 'status'), { recursive: true });
    await fs.writeFile(join(dir, '.iris', 'default', 'status', 'plan.md'), 's', 'utf8');
    await fs.mkdir(linksDir, { recursive: true });
    await fs.writeFile(join(linksDir, 'artifacts.txt'), '.iris/default/status/plan.md\n', 'utf8');

    const inventory = await assets.list(dir, docPath);
    expect(inventory.artifacts).toEqual([
      expect.objectContaining({ path: '.iris/default/status/plan.md', name: 'plan.md', kind: 'file', exists: true }),
    ]);
    await expect(assets.resolveArtifact(dir, docPath, '.iris/default/status/plan.md'))
      .resolves.toBe(join(dir, '.iris', 'default', 'status', 'plan.md'));
  });

  it('reports a path that escapes the root instead of guessing another base', async () => {
    const folder = join(dir, '.iris/default/issue/测试 文档.assets');
    await fs.mkdir(folder);
    await fs.writeFile(join(folder, 'artifacts.txt'), '../../../root-only.txt\n');
    expect((await assets.list(dir, docPath)).artifacts[0]).toMatchObject({ exists: false, error: 'invalid' });
  });

  it('stores a target outside the project as an absolute path and resolves it back', async () => {
    const outside = await createTempDataDir('iris-assets-outside-');
    try {
      const target = join(outside, 'external.bin');
      await fs.writeFile(target, 'bin', 'utf8');
      const entry = await assets.addArtifact(dir, docPath, target);
      expect(entry.path).toBe(target);
      const manifestPath = join(dir, '.iris', 'default', 'issue', '测试 文档.assets', 'artifacts.txt');
      expect(await fs.readFile(manifestPath, 'utf8')).toBe(`${target}\n`);
      const inventory = await assets.list(dir, docPath);
      expect(inventory.artifacts).toEqual([expect.objectContaining({ path: target, exists: true, kind: 'file' })]);
    } finally {
      await removeTempDataDir(outside);
    }
  });

});
