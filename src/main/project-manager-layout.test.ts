/**
 * Layout-v2 write gestures of ProjectManager: sections in doc.create,
 * doc.move (same workspace + type), section.rename, peer workspace
 * creation, initialization, and the read-only refusal of legacy layouts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { ProjectManager } from './project-manager';
import { createTempDataDir, removeTempDataDir } from './persistence';

let dir: string;
let manager: ProjectManager;
const doc = '.iris/default/issue/test.md';

const read = (rel: string): Promise<string> => fs.readFile(join(dir, rel), 'utf8');
const exists = (rel: string): Promise<boolean> =>
  fs.access(join(dir, rel)).then(() => true, () => false);

beforeEach(async () => {
  dir = await createTempDataDir('iris-layout-v2-');
  await fs.mkdir(join(dir, '.iris', 'default', 'issue'), { recursive: true });
  await fs.writeFile(join(dir, doc), 'old\n', 'utf8');
  manager = new ProjectManager();
  await manager.open(dir);
});

afterEach(async () => {
  await manager.close();
  await removeTempDataDir(dir).catch(() => {});
});

describe('doc.create with sections', () => {
  it('creates documents inside a section and rejects unusable section paths', async () => {
    const created = await manager.createDoc({
      workspacePath: '.iris/default',
      type: 'issue',
      title: 'login',
      sectionPath: ' auth / login ',
    });
    expect(created.path).toMatch(/^\.iris\/default\/issue\/auth\/login\/\d{4}-\d{2}-\d{2}-login\.md$/);
    for (const sectionPath of ['../escape', '.hidden', 'a//b', 'x.assets']) {
      await expect(
        manager.createDoc({ workspacePath: '.iris/default', type: 'issue', title: 'x', sectionPath }),
      ).rejects.toMatchObject({ code: 'InvalidPayload' });
    }
    await expect(
      manager.createDoc({ workspacePath: '.iris/default/issue', type: 'issue', title: 'x' }),
    ).rejects.toMatchObject({ code: 'InvalidPayload' });
  });
});

describe('doc.move', () => {
  it('moves a document with its assets inside its type and rebases its links', async () => {
    const companion = '.iris/default/issue/test.assets';
    await fs.mkdir(join(dir, companion));
    await fs.writeFile(join(dir, companion, 'i.png'), 'png');
    const original = '[s](../status/s.md) ![i](./test.assets/i.png) [src](../../../src/a.ts)\n';
    await fs.writeFile(join(dir, doc), original);

    const result = await manager.moveDoc({ path: doc, sectionPath: 'auth' });
    const moved = '.iris/default/issue/auth/test.md';
    expect(result.moves).toEqual([{ from: doc, to: moved }]);
    expect(await exists(doc)).toBe(false);
    expect(await exists('.iris/default/issue/auth/test.assets/i.png')).toBe(true);
    expect(await read(moved)).toBe(
      '[s](../../status/s.md) ![i](./test.assets/i.png) [src](../../../../src/a.ts)\n',
    );

    // Back to the type root: links return to their original text and the
    // emptied section folder stays (sections are user-created folders).
    await manager.moveDoc({ path: moved, sectionPath: '' });
    expect(await read(doc)).toBe(original);
    expect(await exists('.iris/default/issue/auth')).toBe(true);
    const scan = await manager.scan();
    expect(scan.workspaces[0]!.sections).toEqual([{ type: 'issue', path: 'auth' }]);
  });

  it('is a no-op for the current section and refuses to overwrite', async () => {
    await expect(manager.moveDoc({ path: doc, sectionPath: '' })).resolves.toEqual({ moves: [] });
    await fs.mkdir(join(dir, '.iris/default/issue/auth'), { recursive: true });
    await fs.writeFile(join(dir, '.iris/default/issue/auth/test.html'), '<html></html>');
    await expect(manager.moveDoc({ path: doc, sectionPath: 'auth' })).rejects.toMatchObject({
      code: 'WriteConflict',
    });
    expect(await read(doc)).toBe('old\n');
  });

  it('rejects paths outside the layout grammar', async () => {
    await expect(manager.moveDoc({ path: '.iris/issue/x.md', sectionPath: 'a' })).rejects.toMatchObject({
      code: 'InvalidPayload',
    });
    await expect(manager.moveDoc({ path: doc, sectionPath: '../status' })).rejects.toMatchObject({
      code: 'InvalidPayload',
    });
  });
});

describe('section.create', () => {
  it('creates empty (nested) sections that the scanner lists', async () => {
    await expect(
      manager.createSection({ workspacePath: '.iris/default', type: 'report', sectionPath: ' 2026 / q4 ' }),
    ).resolves.toEqual({ sectionPath: '2026/q4' });
    expect(await exists('.iris/default/report/2026/q4')).toBe(true);
    const scan = await manager.scan();
    expect(scan.workspaces[0]!.sections).toEqual([
      { type: 'report', path: '2026' },
      { type: 'report', path: '2026/q4' },
    ]);
  });

  it('rejects existing names (case-insensitive) and invalid paths', async () => {
    await manager.createSection({ workspacePath: '.iris/default', type: 'issue', sectionPath: 'auth' });
    await expect(
      manager.createSection({ workspacePath: '.iris/default', type: 'issue', sectionPath: 'Auth' }),
    ).rejects.toMatchObject({ code: 'WriteConflict' });
    for (const sectionPath of ['', '../x', '.hidden', 'x.assets']) {
      await expect(
        manager.createSection({ workspacePath: '.iris/default', type: 'issue', sectionPath }),
      ).rejects.toMatchObject({ code: 'InvalidPayload' });
    }
  });
});

describe('section.rename', () => {
  it('renames a section in place and reports every moved document', async () => {
    await fs.mkdir(join(dir, '.iris/default/issue/auth/login'), { recursive: true });
    await fs.writeFile(join(dir, '.iris/default/issue/auth/a.md'), 'a');
    await fs.writeFile(join(dir, '.iris/default/issue/auth/login/b.md'), 'b');

    const result = await manager.renameSection({
      workspacePath: '.iris/default',
      type: 'issue',
      sectionPath: 'auth',
      newName: 'security',
    });
    expect(result.sectionPath).toBe('security');
    expect([...result.moves].sort((x, y) => x.from.localeCompare(y.from))).toEqual([
      { from: '.iris/default/issue/auth/a.md', to: '.iris/default/issue/security/a.md' },
      { from: '.iris/default/issue/auth/login/b.md', to: '.iris/default/issue/security/login/b.md' },
    ]);
    expect(await read('.iris/default/issue/security/login/b.md')).toBe('b');
    expect(await exists('.iris/default/issue/auth')).toBe(false);
  });

  it('renames nested sections and allows case-only renames', async () => {
    await fs.mkdir(join(dir, '.iris/default/issue/auth/login'), { recursive: true });
    await fs.writeFile(join(dir, '.iris/default/issue/auth/login/b.md'), 'b');
    const nested = await manager.renameSection({
      workspacePath: '.iris/default',
      type: 'issue',
      sectionPath: 'auth/login',
      newName: 'sso',
    });
    expect(nested.sectionPath).toBe('auth/sso');

    await manager.renameSection({ workspacePath: '.iris/default', type: 'issue', sectionPath: 'auth', newName: 'Auth' });
    expect(await fs.readdir(join(dir, '.iris/default/issue'))).toContain('Auth');
  });

  it('refuses conflicts and multi-segment names', async () => {
    await fs.mkdir(join(dir, '.iris/default/issue/auth'), { recursive: true });
    await fs.writeFile(join(dir, '.iris/default/issue/auth/a.md'), 'a');
    await fs.mkdir(join(dir, '.iris/default/issue/other'));
    await expect(
      manager.renameSection({ workspacePath: '.iris/default', type: 'issue', sectionPath: 'auth', newName: 'Other' }),
    ).rejects.toMatchObject({ code: 'WriteConflict' });
    await expect(
      manager.renameSection({ workspacePath: '.iris/default', type: 'issue', sectionPath: 'auth', newName: 'a/b' }),
    ).rejects.toMatchObject({ code: 'InvalidPayload' });
    await expect(
      manager.renameSection({ workspacePath: '.iris/default', type: 'issue', sectionPath: 'missing', newName: 'x' }),
    ).rejects.toMatchObject({ code: 'WriteFailed' });
  });
});

describe('workspace.create and init', () => {
  it('creates peer workspaces only at .iris/<name> with all typed folders', async () => {
    await expect(manager.createWorkspace({ name: 'spike' })).resolves.toEqual({ path: '.iris/spike' });
    for (const type of ['status', 'issue', 'report', 'misc']) {
      expect(await exists(`.iris/spike/${type}`)).toBe(true);
    }
    expect(await exists('.iris/spike/external.txt')).toBe(true);
    await expect(manager.createWorkspace({ name: 'Spike' })).rejects.toMatchObject({ code: 'WriteFailed' });
    await expect(manager.createWorkspace({ name: 'Default' })).rejects.toMatchObject({ code: 'InvalidPayload' });
    await expect(manager.createWorkspace({ name: 'a/b' })).rejects.toMatchObject({ code: 'InvalidPayload' });
    const scan = await manager.scan();
    expect(scan.workspaces.map((ws) => ws.path)).toEqual(['.iris/default', '.iris/spike']);
  });

  it('initializes the default workspace and stamps layoutVersion 2', async () => {
    const result = await manager.initIris();
    expect(result.createdFolders).toEqual([
      '.iris/default/status',
      '.iris/default/report',
      '.iris/default/misc',
    ]);
    expect(JSON.parse(await read('.iris/settings.json'))).toMatchObject({ version: 1, layoutVersion: 2 });
    expect(await exists('.iris/default/external.txt')).toBe(true);
  });
});

describe('legacy layout', () => {
  it('refuses every write gesture', async () => {
    await fs.mkdir(join(dir, '.iris', 'issue'), { recursive: true });
    await expect(
      manager.createDoc({ workspacePath: '.iris/default', type: 'issue', title: 'x' }),
    ).rejects.toMatchObject({ code: 'LegacyLayout' });
    await expect(manager.createWorkspace({ name: 'spike' })).rejects.toMatchObject({ code: 'LegacyLayout' });
    await expect(manager.initIris()).rejects.toMatchObject({ code: 'LegacyLayout' });
    await expect(manager.moveDoc({ path: doc, sectionPath: 'a' })).rejects.toMatchObject({
      code: 'LegacyLayout',
    });
  });

  it('opens a legacy project without writing anything', async () => {
    const legacy = await createTempDataDir('iris-legacy-open-');
    const other = new ProjectManager();
    try {
      await fs.mkdir(join(legacy, '.iris', 'issue'), { recursive: true });
      await fs.writeFile(join(legacy, '.iris', 'issue', 'a.md'), 'a');
      await fs.writeFile(join(legacy, 'AGENTS.md'), '# agents\n');
      const scan = await other.open(legacy);
      expect(scan.layoutError?.code).toBe('LegacyLayout');
      expect((await fs.readdir(join(legacy, '.iris'))).sort()).toEqual(['issue']);
      expect(await fs.readFile(join(legacy, 'AGENTS.md'), 'utf8')).toBe('# agents\n');
    } finally {
      await other.close();
      await removeTempDataDir(legacy).catch(() => {});
    }
  });
});
