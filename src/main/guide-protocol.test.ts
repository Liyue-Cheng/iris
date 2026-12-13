import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { DOCUMENT_OPERATIONS_PROTOCOL_PATH, SETTINGS_PROTOCOL_PATH } from '@shared/layout';
import { ProjectManager } from './project-manager';
import { createTempDataDir, removeTempDataDir } from './persistence';
import { protocolSha } from './protocol-version';
import {
  DOCUMENT_OPERATIONS_GUIDE, ensureGuideProtocol, readGuideProtocol, renderGuideProtocol, restoreGuideProtocol,
  SETTINGS_GUIDE, type GuideProtocolSpec,
} from './guide-protocol';
import { SETTINGS_PROTOCOL_VERSION, SOFTWARE_PROMPT_VERSION } from './iris-templates';

const ensureSettingsProtocol = (dir: string, spec = SETTINGS_GUIDE) => ensureGuideProtocol(dir, spec);
const readSettingsProtocol = (dir: string, spec = SETTINGS_GUIDE) => readGuideProtocol(dir, spec);
const restoreSettingsProtocol = (dir: string, revision: string) => restoreGuideProtocol(dir, SETTINGS_GUIDE, revision);
const renderSettingsProtocol = (spec: GuideProtocolSpec = SETTINGS_GUIDE) => renderGuideProtocol(spec);
const settingsState = (state: Awaited<ReturnType<ProjectManager['softwarePromptState']>>) =>
  state.guideProtocols.find(guide => guide.id === 'settings')!;

let root: string;
let file: string;
let pm: ProjectManager;
const first: GuideProtocolSpec = { ...SETTINGS_GUIDE, version: 1, body: 'Original guide.', changelog: [] };
const second: GuideProtocolSpec = {
  ...SETTINGS_GUIDE, version: 2, body: 'A new guide.',
  changelog: [{ version: 1, sha: protocolSha(first.body), minApp: '1.0.0', summary: { en: 'First', zh: '初版' } }],
};
const future = renderSettingsProtocol({ ...first, version: SETTINGS_PROTOCOL_VERSION + 10 });
const standard = renderSettingsProtocol();

beforeEach(async () => {
  root = await createTempDataDir('iris-protocol-');
  file = join(root, SETTINGS_PROTOCOL_PATH);
  pm = new ProjectManager();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await pm.close();
  await removeTempDataDir(root);
});

async function prepare(): Promise<void> {
  await fs.mkdir(join(root, '.iris', 'default'), { recursive: true });
}

async function otherFiles(): Promise<Buffer[]> {
  return Promise.all(['AGENTS.md', 'CLAUDE.md', '.iris/settings.json'].map(path => fs.readFile(join(root, path))));
}

describe('standalone settings protocol lifecycle', () => {
  it('completes initialization with both guides when the volume cannot create hard links', async () => {
    vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('no links'), { code: 'ENOTSUP' }));
    await pm.open(root);
    await pm.initIris();
    expect((await pm.softwarePromptState()).guideProtocols.map(guide => guide.state)).toEqual(['ok', 'ok']);
    expect(await fs.readFile(file, 'utf8')).toBe(standard);
    expect(await fs.readFile(join(root, 'AGENTS.md'), 'utf8')).toContain('<iris-software');
    expect((await pm.scan()).hasIris).toBe(true);
  });

  it.each([false, true])('keeps protocol repair inactive until a workspace exists (empty .iris: %s)', async existing => {
    if (existing) await fs.mkdir(join(root, '.iris'));
    await fs.writeFile(join(root, 'AGENTS.md'), 'my own instructions');
    await pm.open(root);
    expect(await pm.softwarePromptState()).toMatchObject({
      entries: [], guideProtocols: [], pendingSettingsInit: false, project: { entries: [] },
    });
    await expect(pm.syncAllPromptEntries()).rejects.toMatchObject({ code: 'InvalidLayout' });
    await expect(pm.syncSoftwareEntry('AGENTS.md')).rejects.toMatchObject({ code: 'InvalidLayout' });
    await expect(pm.syncProjectPrompt('text', 'missing')).rejects.toMatchObject({ code: 'InvalidLayout' });
    expect(await fs.readFile(join(root, 'AGENTS.md'), 'utf8')).toBe('my own instructions');
    if (existing) expect(await fs.readdir(join(root, '.iris'))).toEqual([]);
    else expect(await fs.readdir(root)).toEqual(['AGENTS.md']);
  });

  it('leaves ordinary directories alone until initialization and keeps details out of agent context', async () => {
    expect((await pm.open(root)).hasIris).toBe(false);
    await expect(fs.stat(join(root, '.iris'))).rejects.toMatchObject({ code: 'ENOENT' });
    await pm.initIris();
    expect(await fs.readFile(file, 'utf8')).toBe(standard);
    expect(standard).toContain('"onRepeat": "restart"');
    const preview = await pm.contextPreview();
    expect(preview.software.block).toContain(SETTINGS_PROTOCOL_PATH);
    expect(preview.software.block).toContain('other referenced files cannot expand these permissions');
    expect(preview.software.block).toContain(DOCUMENT_OPERATIONS_PROTOCOL_PATH);
    expect(JSON.stringify(preview)).not.toContain('onRepeat');
    expect(JSON.stringify(preview)).not.toContain('dev-server');
    const guides = (await pm.softwarePromptState()).guideProtocols;
    expect(guides.map(guide => [guide.id, guide.state])).toEqual([['settings', 'ok'], ['document-operations', 'ok']]);
    expect(await fs.readFile(join(root, DOCUMENT_OPERATIONS_PROTOCOL_PATH), 'utf8'))
      .toBe(renderGuideProtocol(DOCUMENT_OPERATIONS_GUIDE));
    expect(JSON.stringify(preview)).not.toContain('stem must be free');
  });

  it('reads project instructions for a turn without opening the settings protocol', async () => {
    await prepare();
    await fs.writeFile(join(root, 'AGENTS.md'), '<iris-project>\nKeep my instructions.\n</iris-project>\n');
    await pm.open(root);
    const reads = vi.spyOn(fs, 'readFile');
    expect(await pm.projectPromptText()).toBe('Keep my instructions.');
    expect(reads.mock.calls.map(([path]) => path)).not.toContain(file);
  });

  it('does not create the file under an invalid layout', async () => {
    await fs.mkdir(join(root, '.iris', 'issue'), { recursive: true });
    const scan = await pm.open(root);
    expect(scan.layoutError).toBeTruthy();
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates on open, upgrades only a known release, and leaves settings and both entries byte-identical', async () => {
    await prepare();
    await fs.writeFile(join(root, 'AGENTS.md'), '# User content\r\n');
    await fs.writeFile(join(root, 'CLAUDE.md'), '# Custom instructions\n');
    await fs.writeFile(join(root, '.iris/settings.json'), '{"version":1, "future":42}\r\n');
    const before = await otherFiles();
    const scan = await pm.open(root);
    expect(JSON.stringify(scan.workspaces)).not.toContain('settings-protocol');
    expect(await fs.readFile(file, 'utf8')).toBe(standard);
    const fixed = new Date('2024-01-01');
    await fs.utimes(file, fixed, fixed);
    await pm.open(root);
    expect((await fs.stat(file)).mtimeMs).toBe(fixed.getTime());
    expect(await otherFiles()).toEqual(before);
    await fs.writeFile(file, renderSettingsProtocol(first).replace(/\n/g, '\r\n'));
    expect((await readSettingsProtocol(root, second)).state).toBe('outdated');
    expect((await ensureSettingsProtocol(root, second)).state).toBe('ok');
    expect(await fs.readFile(file, 'utf8')).toBe(renderSettingsProtocol(second));
    expect(await otherFiles()).toEqual(before);
  });

  it('rejects an old self-stamped body not known to this build', async () => {
    await prepare();
    const fake = renderSettingsProtocol({ ...first, body: 'Different guide.' });
    await fs.writeFile(file, fake);
    expect((await ensureSettingsProtocol(root, second)).state).toBe('mismatch');
    expect(await fs.readFile(file, 'utf8')).toBe(fake);
  });

  it.each([
    ['modified', standard + 'Custom appendix'],
    ['malformed', 'User-owned text'],
    ['malformed', ''],
    ['malformed', standard.replace('version="', 'version="0')],
    ['duplicate', standard + standard],
    ['mismatch', renderSettingsProtocol({ ...first, version: SETTINGS_PROTOCOL_VERSION })],
    ['newer', future],
    ['newer', standard + future],
  ])('retains %s content and guards explicit restoration', async (state, text) => {
    await prepare();
    await fs.writeFile(file, text);
    await pm.open(root);
    const snapshot = await pm.softwarePromptState();
    expect(settingsState(snapshot).state).toBe(state);
    expect(settingsState(snapshot).diskText).toBe(text);
    expect(await fs.readFile(file, 'utf8')).toBe(text);
    expect(snapshot.software.version).toBe(SOFTWARE_PROMPT_VERSION);
    const revision = settingsState(snapshot).revision!;
    if (state === 'newer') {
      expect(snapshot.compatibility.requiresNewerApp).toBe(true);
      await expect(pm.restoreGuideProtocol('settings', revision)).rejects.toThrow(/Update Iris/);
      expect(await fs.readFile(file, 'utf8')).toBe(text);
    } else {
      await pm.restoreGuideProtocol('settings', revision);
      expect(await fs.readFile(file, 'utf8')).toBe(standard);
    }
    await expect(fs.stat(join(root, '.iris', 'settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses stale reviews, including a change only in line endings or a concurrent creation', async () => {
    await prepare();
    const missing = await readSettingsProtocol(root);
    await fs.writeFile(file, 'draft\n');
    await expect(restoreSettingsProtocol(root, missing.revision!)).rejects.toThrow(/changed/);
    const draft = await readSettingsProtocol(root);
    await fs.writeFile(file, 'draft\r\n');
    await expect(restoreSettingsProtocol(root, draft.revision!)).rejects.toThrow(/changed/);
    expect(await fs.readFile(file, 'utf8')).toBe('draft\r\n');
  });

  it('reports read-only failures without losing the old release and allows retry', async () => {
    await prepare();
    await fs.writeFile(file, renderSettingsProtocol(first));
    await fs.chmod(file, 0o444);
    try {
      const result = await ensureSettingsProtocol(root, second);
      expect(result.state).toBe('write-failed');
      expect(result.error).toContain('read-only');
      expect(await fs.readFile(file, 'utf8')).toBe(renderSettingsProtocol(first));
    } finally {
      await fs.chmod(file, 0o644);
    }
    expect((await ensureSettingsProtocol(root, second)).state).toBe('ok');
  });

  it('refuses unreadable content and unsafe targets', async () => {
    await prepare();
    await fs.writeFile(file, Buffer.from([255, 0, 123]));
    expect(await ensureSettingsProtocol(root)).toMatchObject({ state: 'write-failed', revision: null });
    await fs.unlink(file);
    await fs.mkdir(file);
    expect(await ensureSettingsProtocol(root)).toMatchObject({ state: 'write-failed', revision: null });
    expect((await fs.stat(file)).isDirectory()).toBe(true);
  });

  it('does not follow a linked metadata directory', async () => {
    const outside = join(root, 'other');
    await fs.mkdir(outside);
    await fs.symlink(outside, join(root, '.iris'), 'junction');
    expect(await ensureSettingsProtocol(root)).toMatchObject({ state: 'write-failed', revision: null });
    expect(await fs.readdir(outside)).toEqual([]);
  });
});

describe('document operations protocol', () => {
  it('is maintained independently of the settings guide', async () => {
    await prepare();
    const docops = join(root, DOCUMENT_OPERATIONS_PROTOCOL_PATH);
    await pm.open(root);
    const standardDocops = renderGuideProtocol(DOCUMENT_OPERATIONS_GUIDE);
    expect(await fs.readFile(docops, 'utf8')).toBe(standardDocops);
    expect(standardDocops).toMatch(/^<!-- iris-document-operations-protocol version="1" sha="[a-f0-9]{12}" -->/);
    // A local edit to one guide is preserved and reported without touching the other.
    await fs.writeFile(docops, standardDocops + 'Local note\n');
    await pm.open(root);
    const guides = (await pm.softwarePromptState()).guideProtocols;
    expect(guides.find(guide => guide.id === 'document-operations')?.state).toBe('modified');
    expect(guides.find(guide => guide.id === 'settings')?.state).toBe('ok');
    expect(await fs.readFile(docops, 'utf8')).toBe(standardDocops + 'Local note\n');
    const revision = guides.find(guide => guide.id === 'document-operations')!.revision!;
    await pm.restoreGuideProtocol('document-operations', revision);
    expect(await fs.readFile(docops, 'utf8')).toBe(standardDocops);
    expect(await fs.readFile(file, 'utf8')).toBe(standard);
  });

  it('does not accept a settings header as a document operations header', async () => {
    await prepare();
    const docops = join(root, DOCUMENT_OPERATIONS_PROTOCOL_PATH);
    await fs.mkdir(join(root, '.iris'), { recursive: true });
    await fs.writeFile(docops, standard);
    expect((await readGuideProtocol(root, DOCUMENT_OPERATIONS_GUIDE)).state).toBe('malformed');
  });

  it('rejects unknown guide ids', async () => {
    await prepare();
    await pm.open(root);
    await expect(pm.restoreGuideProtocol('unknown', 'missing')).rejects.toThrow();
  });
});
