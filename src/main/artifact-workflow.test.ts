import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectManager } from './project-manager';
import { QuickAccessManager } from './quick-access-manager';
import { AssetManager } from './asset-manager';
import { createTempDataDir, removeTempDataDir } from './persistence';
import { applyStructure, planStructure } from './structure-change';
import * as atomic from './atomic-write';
import { parsePathList, storedPathFor } from './path-list';

let root: string;
const issue = '.iris/default/issue/build.md';
const assets = '.iris/default/issue/build.assets';
const manifest = assets + '/artifacts.txt';
const report = '.iris/default/report/check.md';
const quick = '.iris/release/quick-access.txt';
const asset = new AssetManager();
const read = (path: string) => fs.readFile(join(root, path), 'utf8');
async function put(path: string, value: string): Promise<void> {
  await fs.mkdir(dirname(join(root, path)), { recursive: true });
  await fs.writeFile(join(root, path), value);
}
beforeEach(async () => {
  root = await createTempDataDir('iris-artifact-workflow-');
  await put(issue, '[report](../report/check.md#QA)\n[preview](./build.assets/preview/index.html)\n');
  await put(report, 'original');
  await put('.iris/release/report/check.md', 'other');
  await put(quick, '# pinned\n' + issue + '\n' + report + '\n');
  await put('dist/version/app.exe', 'executable fixture');
  await put(assets + '/preview/index.html', '<link href="css/theme.css"><a href="../../../report/check.md">QA</a>');
  await put(assets + '/preview/css/theme.css', 'div{background:url(../a.png)}');
  await put(assets + '/preview/a.png', 'image');
  await put(manifest, '# Preview\r\n\r\n' + assets + '/preview\r\n' + report + '\r\ndist/version\r\n');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await removeTempDataDir(root);
});

describe('resource trees and project-root manifests', () => {
  it.each(['publish', 'collision', 'moved', 'reopened', 'copy error'] as const)(
    'allows a second window to save during a folder import and rechecks before commit (%s)', async outcome => {
      const manager = new ProjectManager();
      const peer = new ProjectManager();
      await manager.open(root);
      await peer.open(root);
      const target = assets + '/dist';
      const copy = fs.copyFile.bind(fs);
      let release!: () => void;
      const paused = new Promise<void>(resolve => { release = resolve; });
      let signal!: () => void;
      const started = new Promise<void>(resolve => { signal = resolve; });
      vi.spyOn(fs, 'copyFile').mockImplementationOnce(async (...args) => {
        signal();
        await paused;
        if (outcome === 'copy error') throw new Error('interrupted copy');
        await copy(...args);
      });
      const pending = manager.createAssetFolder(issue, '', join(root, 'dist'));
      try {
        await Promise.race([started, pending]);
        expect(await fs.readdir(join(root, assets))).not.toContain('dist');
        await peer.writeDoc(report, 'new content', 'original');
        expect(await read(report)).toBe('new content');
        if (outcome === 'collision') await put(target + '/original.txt', 'keep me');
        if (outcome === 'moved') await peer.moveDoc({ path: issue, sectionPath: 'moved' });
        if (outcome === 'reopened') await manager.open(root);
        release();
        if (outcome === 'publish') {
          await pending;
          expect(await read(target + '/version/app.exe')).toBe('executable fixture');
        } else {
          await expect(pending).rejects.toThrow();
          await expect(read(target + '/version/app.exe')).rejects.toMatchObject({ code: 'ENOENT' });
          if (outcome === 'collision') expect(await read(target + '/original.txt')).toBe('keep me');
          if (outcome === 'moved') await expect(fs.stat(join(root, assets))).rejects.toMatchObject({ code: 'ENOENT' });
        }
        expect((await fs.readdir(root)).filter(f => f.startsWith('.iris-import-'))).toEqual([]);
      } finally {
        release();
        await pending.catch(() => {});
        await Promise.all([manager.close(), peer.close()]);
      }
    },
  );

  it('keeps registered items in resources and counts the entire owned tree only for deletion', async () => {
    const initial = await asset.list(root, issue);
    expect(initial.assets.map(row => row.name)).toEqual(['preview']);
    expect(initial.artifacts.map(a => a.origin)).toEqual(['resource', 'document', 'project']);
    expect(await asset.managedFileCount(root, issue)).toBe(3);
    const local = { docPath: issue, targetPath: assets + '/preview', childPath: '' };
    const preview = await asset.listFolder(root, local);
    expect(preview.children.map(c => c.name)).toEqual(['css', 'a.png', 'index.html']);
    expect((await asset.listFolder(root, { ...local, childPath: 'css' })).children[0]?.markdownUrl)
      .toBe('./build.assets/preview/css/theme.css');
    const build = await asset.listFolder(root, { ...local, targetPath: 'dist/version' });
    expect(build.children[0]?.name).toBe('app.exe');
    await asset.addArtifact(root, issue, 'dist/version/app.exe');
    await asset.addArtifact(root, issue, './dist/version/app.exe');
    expect(await read(manifest)).toContain('dist/version\r\ndist/version/app.exe\r\n');
    await asset.removeArtifact(root, issue, assets + '/preview');
    expect(await read(manifest)).toBe('# Preview\r\n\r\n' + report + '\r\ndist/version\r\ndist/version/app.exe\r\n');
    expect((await asset.list(root, issue)).assets.map(f => f.name)).toEqual(['preview']);
    expect(await read(assets + '/preview/a.png')).toBe('image');
    expect(await read('dist/version/app.exe')).toBe('executable fixture');
  });

  it('copies folders without flattening or merging and never treats the index as a resource', async () => {
    await asset.createFolder(root, issue, 'empty');
    await asset.createFolder(root, issue, '', join(root, 'dist'));
    expect(await read(assets + '/dist/version/app.exe')).toBe('executable fixture');
    await expect(asset.createFolder(root, issue, '', join(root, 'dist'))).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(asset.createFolder(root, issue, '', root)).rejects.toThrow();
    await expect(asset.createFolder(root, issue, '../other')).rejects.toThrow();
    await expect(asset.createFolder(root, issue, 'artifacts.txt')).rejects.toThrow();
    await asset.import(root, { docPath: issue, name: 'artifacts.txt', mimeType: 'text/plain', bytes: new Uint8Array([97]) });
    expect((await asset.list(root, issue)).assets.map(a => a.name)).toEqual(['dist', 'empty', 'preview', 'artifacts-2.txt']);
    await fs.writeFile(join(root, 'dist/version/app.exe'), 'updated');
    expect(await read(assets + '/dist/version/app.exe')).toBe('executable fixture');
  });

  it('tracks the same nested target in the source, registration, and folder listing', async () => {
    const path = assets + '/preview/index.html';
    const raw = '# Demo\r\n\r\n[one](./build.assets/preview/index.html)\r\n[two][id]\r\n\r\n[id]: ./build.assets/preview/index.html?q=x';
    await put(issue, raw);
    await asset.addArtifact(root, issue, path);
    const snapshot = await asset.list(root, issue);
    const normalized = raw.replaceAll('\r\n', '\n');
    expect(snapshot.references).toEqual(['[one]', '[two]'].map(label =>
      ({ absolutePath: join(root, path), offset: normalized.indexOf(label) })));
    const nested = await asset.listFolder(root, { docPath: issue, targetPath: assets + '/preview', childPath: '' });
    expect(nested.children.find(row => row.name === 'index.html')).toMatchObject({
      absolutePath: snapshot.artifacts.at(-1)?.absolutePath, size: (await read(path)).length,
    });
    await asset.editArtifacts(root, { docPath: issue, revision: snapshot.revision,
      change: { kind: 'remove', paths: [assets + '/preview'] } });
    expect((await asset.list(root, issue)).artifacts.at(-1)?.path).toBe(path);
    expect((await asset.list(root, issue)).assets[0]?.name).toBe('preview');
  });

  it('imports into the current resource directory without allowing a parent escape', async () => {
    const file = { docPath: issue, name: 'demo.txt', bytes: Buffer.from('hello'), mimeType: 'text/plain' };
    await asset.createFolder(root, issue, 'new', undefined, undefined, 'preview');
    const imported = await asset.import(root, { ...file, folder: 'preview/new' });
    expect(imported.markdownUrl).toBe('./build.assets/preview/new/demo.txt');
    expect(await read(assets + '/preview/new/demo.txt')).toBe('hello');
    for (const folder of ['../', 'preview/../', '/dist', 'preview/index.html', 'removed']) {
      await expect(asset.import(root, { ...file, folder })).rejects.toThrow();
      await expect(asset.createFolder(root, issue, 'bad', undefined, undefined, folder)).rejects.toThrow();
    }
  });

  it('distinguishes foreign-platform, missing and invalid targets and counts each row once', async () => {
    const foreign = process.platform === 'win32' ? '/Users/test/out.zip' : 'Z:\\Review\\out.zip';
    await put(manifest, [foreign, 'missing.zip', '../bad.zip', foreign, './missing.zip', '../bad.zip'].join('\n'));
    const inventory = await asset.list(root, issue);
    expect(inventory.artifacts.map(row => row.error)).toEqual(['unsupported-platform', 'missing', 'invalid']);
    await asset.editArtifacts(root, { docPath: issue, revision: inventory.revision,
      change: { kind: 'remove', paths: [foreign, '../bad.zip'] } });
    expect(await read(manifest)).toBe('missing.zip\n./missing.zip\n');
  });

  it('repairs in place, preserves comments, BOM and line endings, and undoes without guessing', async () => {
    const before = '\uFEFF# First\r\nold.zip\r\n\n# keep\n./old.zip\n' + report;
    await put(manifest, before);
    const edit = await asset.editArtifacts(root, { docPath: issue, revision: (await asset.list(root, issue)).revision,
      change: { kind: 'replace', path: 'old.zip', targetPath: join(root, 'dist/version/app.exe') } });
    expect(await read(manifest)).toBe('\uFEFF# First\r\ndist/version/app.exe\r\n\n# keep\n' + report);
    const undo = { kind: 'undo' as const, token: edit.undoToken! };
    await asset.editArtifacts(root, { docPath: issue, revision: (await asset.list(root, issue)).revision, change: undo });
    expect(await read(manifest)).toBe(before);
    await expect(asset.editArtifacts(root, { docPath: issue, revision: (await asset.list(root, issue)).revision,
      change: undo })).rejects.toThrow();
  });

  it('rejects conflicting repairs, invalid batches and stale undo without partial writes', async () => {
    const before = await read(manifest);
    const snapshot = { docPath: issue, revision: (await asset.list(root, issue)).revision };
    await expect(asset.editArtifacts(root, { ...snapshot,
      change: { kind: 'replace', path: report, targetPath: './dist/version' } })).rejects.toThrow();
    await expect(asset.editArtifacts(root, { ...snapshot, change: { kind: 'register',
      paths: ['dist/version/app.exe', issue] } })).rejects.toThrow();
    expect(await read(manifest)).toBe(before);
    const batch = await asset.editArtifacts(root, { ...snapshot, change: { kind: 'register',
      paths: ['dist/version/app.exe', './dist/version/app.exe', assets + '/preview/index.html'] } });
    expect(batch.changed).toBe(2);
    const latest = await read(manifest) + '# external\n';
    await put(manifest, latest);
    await expect(asset.editArtifacts(root, { ...snapshot, change: { kind: 'remove', paths: [report] } })).rejects.toThrow();
    await expect(asset.editArtifacts(root, { docPath: issue, revision: (await asset.list(root, issue)).revision,
      change: { kind: 'undo', token: batch.undoToken! } })).rejects.toThrow();
    expect(await read(manifest)).toBe(latest);
  });

  it('limits previews to image files in owned or registered trees and rechecks registration', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    await put(assets + '/preview/icon.svg', svg);
    await put('dist/version/icon.svg', svg);
    await put('dist/unregistered.svg', svg);
    const preview = (targetPath: string, childPath = '') => asset.readImage(root, { docPath: issue, targetPath, childPath });
    expect((await preview(assets + '/preview', 'icon.svg')).mimeType).toBe('image/svg+xml');
    expect((await preview('dist/version', 'icon.svg')).mimeType).toBe('image/svg+xml');
    await expect(preview(assets + '/preview/a.png')).rejects.toThrow();
    await expect(preview('dist/version', 'app.exe')).rejects.toThrow();
    await expect(preview('dist/unregistered.svg')).rejects.toThrow();
    await expect(preview('dist/version', '../unregistered.svg')).rejects.toThrow();
    await asset.removeArtifact(root, issue, 'dist/version');
    await expect(preview('dist/version', 'icon.svg')).rejects.toThrow();
  });

  it('refuses self, metadata, foreign private resources, unregistered folders and child escapes', async () => {
    await put('.iris/default/report/check.assets/a.png', 'image');
    for (const path of [issue, manifest, quick, '.iris/default/report', '.iris/default/report/check.assets/a.png']) {
      await expect(asset.addArtifact(root, issue, path)).rejects.toThrow();
    }
    await expect(asset.listFolder(root, { docPath: issue, targetPath: 'dist', childPath: '' })).rejects.toThrow();
    await expect(asset.resolveArtifact(root, issue, 'dist/version', '../')).rejects.toThrow();
    await expect(asset.resolveArtifact(root, issue, 'dist/version', 'app.exe')).resolves.toBe(join(root, 'dist/version/app.exe'));
  });

  it('trashes an issue with its whole resource tree but preserves every independently owned result', async () => {
    const manager = new ProjectManager();
    await manager.open(root);
    try {
      const result = await manager.deleteDoc(issue, path => fs.rename(path, join(root, 'trash')));
      expect(result.assetCount).toBe(3);
      expect(await read('trash/build.assets/preview/index.html')).toContain('theme.css');
      expect(await read(report)).toBe('original');
      expect(await read('dist/version/app.exe')).toBe('executable fixture');
      expect((await parsePathList(await read(quick), root)).entries[0]?.error).toBe('missing');
    } finally { await manager.close(); }
  });

  it('keeps portable entries after a project copy and absolute targets at their original location', async () => {
    const copy = await createTempDataDir('iris-artifact-copy-');
    try {
      await fs.cp(root, copy, { recursive: true });
      const outside = join(root, 'dist/version/app.exe');
      await asset.addArtifact(copy, issue, outside);
      const inventory = await asset.list(copy, issue);
      expect(inventory.artifacts.map(a => [a.origin, a.exists])).toEqual([
        ['resource', true], ['document', true], ['project', true], ['outside', true],
      ]);
      expect(await asset.resolveArtifact(copy, issue, report)).toBe(join(copy, report));
      expect(await asset.resolveArtifact(copy, issue, outside)).toBe(outside);
      await asset.addArtifact(copy, issue, copy);
      await expect(asset.resolveArtifact(copy, issue, '.', manifest)).rejects.toThrow();
      await expect(asset.listFolder(copy, { docPath: issue, targetPath: '.', childPath: '.iris' })).rejects.toThrow();
    } finally { await removeTempDataDir(copy); }
  });

  it('never reads or updates retired manifests, including when both generations are present', async () => {
    const pins = new QuickAccessManager();
    const ws = '.iris/default';
    const previousPins = ws + '/external.txt';
    const previousLinks = assets + '/links.txt';
    const legacyDoc = ws + '/issue/other.md';
    await put(legacyDoc, 'other');
    await put(ws + '/issue/other.assets/links.txt', '../report/check.md\n');
    await put(previousPins, '../../dist\n' + report + '\n');
    await put(previousLinks, '../../../dist/version/app.exe\n' + report + '\n');
    expect((await pins.list(root, ws)).entries).toEqual([]);
    const oldOnly = await asset.list(root, legacyDoc);
    expect(oldOnly.artifacts).toEqual([]);
    expect(oldOnly.assets.map(a => a.name)).toEqual(['links.txt']);
    expect((await asset.list(root, issue)).artifacts.map(a => a.path)).toEqual([
      assets + '/preview', report, 'dist/version',
    ]);

    await pins.add(root, ws, join(root, report));
    await applyStructure(await planStructure(root, { kind: 'document', path: report, sectionPath: 'QA' }));
    const next = '.iris/default/report/QA/check.md';
    expect(await read(ws + '/quick-access.txt')).toBe(next + '\n');
    expect(await read(manifest)).toContain(next);
    expect(await read(previousPins)).toBe('../../dist\n' + report + '\n');
    expect(await read(previousLinks)).toBe('../../../dist/version/app.exe\n' + report + '\n');
  });

  it('only accepts project-internal absolute paths at the picker boundary', async () => {
    const path = 'dist/version/app.exe';
    const absolute = join(root, path);
    await put(manifest, absolute + '\n');
    await put(quick, absolute + '\n');
    const pins = new QuickAccessManager();
    expect((await pins.list(root, '.iris/release')).entries[0]?.error).toBe('invalid');
    expect((await asset.list(root, issue)).artifacts[0]?.error).toBe('invalid');
    await expect(asset.resolveArtifact(root, issue, absolute)).rejects.toThrow();
    await asset.addArtifact(root, issue, absolute);
    await pins.add(root, '.iris/release', absolute);
    expect(await read(manifest)).toBe(absolute + '\n' + path + '\n');
    expect(await read(quick)).toBe(absolute + '\n' + path + '\n');
    await asset.removeArtifact(root, issue, absolute);
    expect(await read(manifest)).toBe(path + '\n');
    expect(await read(path)).toBe('executable fixture');
  });

  it('converts old list entries by their original bases once and never infers a missing target by name', async () => {
    await put('AGENTS.md', 'agent');
    await put('dist/中文 说明 #1.txt', 'deliverable');
    const migrated = [
      storedPathFor(root, join(root, '.iris/default', '../../AGENTS.md')),
      storedPathFor(root, join(root, '.iris/default', '../../dist')),
      storedPathFor(root, join(root, dirname(issue), '../../../dist/中文 说明 #1.txt')),
      storedPathFor(root, join(root, dirname(issue), '../report/check.md')),
    ];
    expect(migrated).toEqual(['AGENTS.md', 'dist', 'dist/中文 说明 #1.txt', report]);
    const parsed = await parsePathList(migrated.join('\n'), root);
    expect(parsed.diagnostics).toEqual([]);
    await put(manifest, './build.assets/preview/index.html\n../../../dist/中文 说明 #1.txt\n');
    const before = (await asset.list(root, issue)).artifacts;
    expect(before.map(a => a.error)).toEqual(['missing', 'invalid']);
    await put('build.assets/preview/index.html', 'root target');
    expect(await asset.resolveArtifact(root, issue, before[0]!.path)).toBe(join(root, 'build.assets/preview/index.html'));
  });

  it('keeps whole-line comments distinct from # in filenames and rejects wrong bases', async () => {
    await put('#résumé #1.pdf', 'test');
    const item = storedPathFor(root, join(root, '#résumé #1.pdf'));
    expect(item).toBe('./#résumé #1.pdf');
    const parsed = await parsePathList('  # note\n\n' + item + '\n' + item + '\n../../dist\n', root);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]?.exists).toBe(true);
    expect(parsed.entries[1]?.error).toBe('invalid');
  });
});

describe('structure preview and integrity across workspaces', () => {
  it.runIf(process.platform === 'win32')('rewrites mixed-case lists that Windows opens by their canonical names', async () => {
    await fs.rename(join(root, manifest), join(root, assets, 'Artifacts.txt'));
    await fs.rename(join(root, quick), join(root, '.iris/release/Quick-Access.txt'));
    const manager = new ProjectManager();
    await manager.open(root);
    try {
      const { moves } = await manager.moveDoc({ path: report, sectionPath: 'checked' });
      const next = moves[0]!.to;
      expect((await asset.list(root, issue)).artifacts).toContainEqual(expect.objectContaining({ path: next, exists: true }));
      expect((await new QuickAccessManager().list(root, '.iris/release')).entries)
        .toContainEqual(expect.objectContaining({ storedPath: next, exists: true }));
    } finally { await manager.close(); }
  });

  it.each(['', 'windows'])('round trips across workspaces at section "%s" without rebinding a same-name report', async sectionPath => {
    const manager = new ProjectManager();
    await manager.open(root);
    try {
      const targetWorkspace = '.iris/release';
      const request = { path: issue, targetWorkspace, sectionPath };
      const preview = await manager.previewStructure({ kind: 'document', ...request });
      expect(preview.crossWorkspace).toBe(true);
      expect(preview.paths).toHaveLength(2);
      expect(preview.files.some(f => f.from === quick)).toBe(true);
      const old = await read(issue);
      const list = await read(manifest);
      const { moves } = await manager.moveDoc({ ...request, previewId: preview.id });
      const target = moves[0]!.to;
      const moved = target.replace(/\.md$/, '.assets');
      expect(await read(target)).toContain((sectionPath ? '../../../' : '../../') + 'default/report/check.md#QA');
      expect(await read(target)).toContain('./build.assets/preview/index.html');
      expect(await read(moved + '/artifacts.txt')).toBe(list.replace(assets, moved));
      expect(await read(quick)).toContain(target);
      expect(await read(moved + '/preview/index.html')).toContain('default/report/check.md');
      expect(await read(moved + '/preview/css/theme.css')).toBe('div{background:url(../a.png)}');
      await manager.moveDoc({ path: target, targetWorkspace: '.iris/default', sectionPath: '' });
      expect(await read(issue)).toBe(old);
      expect(await read(manifest)).toBe(list);
      expect(await read(report)).toBe('original');
    } finally { await manager.close(); }
  });

  it('rewrites inbound paths in several workspaces and skips examples, comments and unrelated text', async () => {
    await put('.iris/other/issue/test.assets/artifacts.txt', '# ' + report + '\n' + report + '\n');
    await put('.iris/other/issue/test.md', '[x](../../default/report/check.md)\n`[x](../../default/report/check.md)`\n');
    const request = { kind: 'document' as const, path: report, sectionPath: 'spec #1' };
    const plan = await planStructure(root, request);
    expect(await read(report)).toBe('original');
    await applyStructure(plan);
    const newPath = '.iris/default/report/spec #1/check.md';
    expect(await read(newPath)).toBe('original');
    expect(await read(manifest)).toContain(newPath);
    expect(await read(quick)).toContain(newPath);
    expect(await read('.iris/other/issue/test.assets/artifacts.txt')).toBe('# ' + report + '\n' + newPath + '\n');
    expect(await read('.iris/other/issue/test.md')).toBe('[x](../../default/report/spec%20%231/check.md)\n`[x](../../default/report/check.md)`\n');
  });

  it('rejects stale previews before moving, and rolls back a failure after a previous reference write', async () => {
    const request = { kind: 'document' as const, path: issue, sectionPath: 'dest' };
    const stale = await planStructure(root, request);
    await put(report, 'concurrent edit');
    await expect(applyStructure(stale)).rejects.toThrow();
    expect(await read(report)).toBe('concurrent edit');
    const original = await read(issue);
    const plan = await planStructure(root, request);
    const write = atomic.writeFileAtomic;
    vi.spyOn(atomic, 'writeFileAtomic').mockImplementationOnce(write)
      .mockRejectedValueOnce(new Error('injected write failure')).mockImplementation(write);
    await expect(applyStructure(plan)).rejects.toThrow('injected write failure');
    expect(await read(issue)).toBe(original);
    expect(await read(manifest)).toContain(assets + '/preview');
    await expect(fs.stat(join(root, '.iris/default/issue/dest'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a section lift when the parent already owns the same document stem', async () => {
    await put('.iris/default/issue/staging/build.html', '<p>other</p>');
    await expect(planStructure(root, {
      kind: 'lift', workspacePath: '.iris/default', type: 'issue', sectionPath: 'staging',
    })).rejects.toMatchObject({ code: 'WriteConflict' });
    expect(await read(manifest)).toContain(report);
  });

  it('keeps pinned directories and nested resources valid during a section rename and lift', async () => {
    await applyStructure(await planStructure(root, { kind: 'document', path: issue, sectionPath: 'first' }));
    const base = { workspacePath: '.iris/default', type: 'issue' as const };
    await applyStructure(await planStructure(root, { ...base, kind: 'rename', sectionPath: 'first', newName: 'second' }));
    expect(await read(quick)).toContain('/second/build.md');
    expect(await read(manifest.replace('/build.', '/second/build.'))).toContain('/second/build.assets/preview');
    await applyStructure(await planStructure(root, { ...base, kind: 'lift', sectionPath: 'second' }));
    expect(await read(quick)).toContain(issue);
    expect(await read(manifest)).toContain(assets + '/preview');
  });
});
