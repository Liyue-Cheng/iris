// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ArtifactEntry, AssetInventory } from '@shared/types';
import { assetRows, formatBytes, matchesSearch, primaryAction, resourceEntries, systemAction } from '@renderer/components/doc/assets/model';

const docPath = '.iris/default/issue/build.md';
const directoryPath = '.iris/default/issue/build.assets';
const absolute = 'E:\\test\\' + directoryPath.replaceAll('/', '\\');
const entry: ArtifactEntry = {
  path: directoryPath + '/images', absolutePath: absolute + '\\images', name: 'images',
  kind: 'directory', origin: 'resource', projectPath: directoryPath + '/images', exists: true, size: null,
};
const image: ArtifactEntry = {
  path: directoryPath + '/images/test.png', absolutePath: absolute + '\\images\\test.png',
  name: 'test.png', kind: 'file', origin: 'resource', projectPath: directoryPath + '/images/test.png',
  markdownUrl: './build.assets/images/test.png', exists: true, size: 500,
};
const inventory: AssetInventory = {
  docPath, directoryPath, directoryExists: true, sourceRevision: 'v1', revision: 'v1',
  references: [{ absolutePath: image.absolutePath!, offset: 10 }, { absolutePath: image.absolutePath!, offset: 30 }],
  assets: [{ path: entry.path, absolutePath: entry.absolutePath!, name: 'images', kind: 'directory',
    size: null, referenceCount: 0, exists: true, mimeType: '', markdownUrl: './build.assets/images' }],
  artifacts: [entry],
};
beforeEach(() => { Object.assign(window, { api: { platform: 'win32' } }); });
afterEach(() => { Reflect.deleteProperty(window, 'api'); });

describe('asset view model', () => {
  it('preserves ownership, nested references and registration independently', () => {
    const [parent] = assetRows(inventory, resourceEntries(inventory), null, []);
    expect(parent?.registration).toBe(entry.path);
    const folder = { targetPath: entry.path, name: entry.name, childPath: '' };
    const listing = [{ ...image, path: 'test.png' }];
    const [child] = assetRows(inventory, listing, folder, []);
    expect(child).toMatchObject({ registration: null, references: [10, 30],
      request: { targetPath: entry.path, childPath: 'test.png' } });
    const registered = { ...image, path: './' + image.path, absolutePath: image.absolutePath!.toUpperCase() };
    const [independent] = assetRows({ ...inventory, artifacts: [registered] }, listing, folder, []);
    expect(independent?.registration).toBe(registered.path);
    expect(matchesSearch(independent!, 'IMAGES\\Test')).toBe(true);
    expect(matchesSearch(independent!, 'another.png')).toBe(false);
  });

  it('shows a repair action for broken registrations and never runs an installer by default', () => {
    const exe = { ...image, name: 'setup.EXE', path: 'dist/setup.EXE', origin: 'project' as const };
    const entries = [entry, image, exe, { ...exe, exists: false, error: 'missing' as const },
      { ...image, name: 'Readme.md', origin: 'document' as const }];
    const rows = assetRows({ ...inventory, artifacts: entries }, entries, null, []);
    expect(rows.map(primaryAction)).toEqual(['enter', 'preview', 'reveal', 'repair', 'view']);
    expect(rows[2]?.executable).toBe(true);
    expect(rows[1]?.parent).toBe('images');
  });

  it('opens ordinary deliverables directly, reserving internal viewing for Iris documents', () => {
    const files = ['notes.md', 'preview.html', 'result.PDF', 'archive.zip', 'measurements.csv'].map(name =>
      ({ ...image, path: name, name, absolutePath: absolute + '\\' + name }));
    const entries = [...files, { ...files[1]!, origin: 'document' as const }];
    expect(assetRows(inventory, entries, null, []).map(primaryAction))
      .toEqual(['open', 'open', 'open', 'open', 'open', 'view']);
  });

  it('keeps scripts, launchers and installers behind a separate run action', () => {
    const programs = ['setup.msi', 'app.EXE', 'Preview.cmd', 'start.sh', 'launch.command', 'tool.lnk', 'job.PS1', 'a.scr'];
    const entries = programs.map(name => ({ ...image, name, path: name }));
    const rows = assetRows(inventory, entries, null, []);
    expect(rows.every(row => row.executable && primaryAction(row) === 'reveal')).toBe(true);
  });

  it('does not offer missing files to the operating system', () => {
    const files = [{ ...image, exists: false }, { ...image, exists: false, absolutePath: 'E:\\missing.txt' }];
    expect(assetRows(inventory, files, null, []).map(primaryAction)).toEqual(['jump', 'unavailable']);
  });

  it('keeps one system action per item and leaves Iris documents to the menu', () => {
    const exe = { ...image, name: 'setup.exe', path: 'dist/setup.exe', origin: 'project' as const };
    const entries = [entry, image, { ...image, name: 'a.pdf', path: 'a.pdf' }, exe,
      { ...image, name: 'Readme.md', origin: 'document' as const }, { ...exe, exists: false, error: 'missing' as const }];
    const rows = assetRows({ ...inventory, artifacts: entries }, entries, null, []);
    expect(rows.map(systemAction)).toEqual(['openFolder', 'open', 'open', 'run', null, 'repair']);
    const unregistered = assetRows({ ...inventory, artifacts: [] }, [{ ...image, exists: false }], null, []);
    expect(unregistered.map(systemAction)).toEqual([null]);
  });

  it('formats bytes without implying a size for folders', () => {
    expect([null, 0, 1024, 126976, 1048576, 1610612736].map(formatBytes))
      .toEqual(['', '0 B', '1 KiB', '124 KiB', '1 MiB', '1.5 GiB']);
  });
});
