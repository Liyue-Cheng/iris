/**
 * End-to-end prompt version management through ProjectManager
 * (issue: 实现提示词的版本管理): opening never writes, confirmed upgrade,
 * newer-block protection,
 * the settings.json high-water mark, explicit downgrade and compatibility.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { ProjectManager } from './project-manager';
import { createTempDataDir, removeTempDataDir } from './persistence';
import { buildSoftwareBlock, classifySoftwareBlock } from './software-prompt';
import { SOFTWARE_PROMPT_VERSION } from './iris-templates';
import { readProjectSettings, readProjectSettingsVersions } from './project-settings';

let dir: string;
let pm: ProjectManager;

const NEWER = SOFTWARE_PROMPT_VERSION + 1;
const newerBlock = buildSoftwareBlock({ version: NEWER, body: 'Rules from the future.' });
const OLDER = SOFTWARE_PROMPT_VERSION - 1;
const olderBlock = buildSoftwareBlock({ version: OLDER, body: 'Rules from an older Iris.' });

async function readAgents(): Promise<string> {
  return fs.readFile(join(dir, 'AGENTS.md'), 'utf8');
}

async function writeSettingsField(patch: Record<string, unknown>): Promise<void> {
  const path = join(dir, '.iris', 'settings.json');
  const raw = JSON.parse(await fs.readFile(path, 'utf8')) as Record<string, unknown>;
  await fs.writeFile(path, `${JSON.stringify({ ...raw, ...patch }, null, 2)}\n`, 'utf8');
}

beforeEach(async () => {
  dir = await createTempDataDir('iris-prompt-version-');
  await fs.mkdir(join(dir, '.iris', 'default'), { recursive: true });
  pm = new ProjectManager({ appVersion: '9.9.9' });
  await pm.open(dir);
  await pm.initIris();
});

afterEach(async () => {
  await pm.close();
  await removeTempDataDir(dir).catch(() => {});
});

describe('prompt version management', () => {
  it('records the protocol high-water mark with the writing app version', async () => {
    expect((await readProjectSettingsVersions(dir)).softwarePrompt).toEqual({
      version: SOFTWARE_PROMPT_VERSION,
      writtenBy: '9.9.9',
    });
    const state = await pm.softwarePromptState();
    expect(state.software.version).toBe(SOFTWARE_PROMPT_VERSION);
    expect(state.entries[0]).toMatchObject({ state: 'ok', diskVersion: SOFTWARE_PROMPT_VERSION });
    expect(state.compatibility.requiresNewerApp).toBe(false);
  });

  it('opening a project never writes entry files or settings, even for an upgrade', async () => {
    await fs.writeFile(join(dir, 'AGENTS.md'), `# Intro\n\n${olderBlock}`, 'utf8');
    const settingsBefore = await fs.readFile(join(dir, '.iris', 'settings.json'), 'utf8');
    await pm.close();
    pm = new ProjectManager({ appVersion: '9.9.9' });
    await pm.open(dir);

    const state = await pm.softwarePromptState();
    expect(state.entries[0]).toMatchObject({ state: 'outdated', diskVersion: OLDER });
    expect(await readAgents()).toBe(`# Intro\n\n${olderBlock}`);
    expect(await fs.readFile(join(dir, '.iris', 'settings.json'), 'utf8')).toBe(settingsBefore);
  });

  it('opening a project without settings neither creates them nor imports entry-file prompts', async () => {
    await pm.close();
    await fs.unlink(join(dir, '.iris', 'settings.json'));
    await fs.writeFile(join(dir, 'AGENTS.md'), `${olderBlock}\n<iris-project>\nUse pnpm.\n</iris-project>\n`, 'utf8');
    pm = new ProjectManager({ appVersion: '9.9.9' });
    await pm.open(dir);

    const state = await pm.softwarePromptState();
    expect(state.pendingSettingsInit).toBe(true);
    expect(state.project.text).toBe('Use pnpm.');
    await expect(fs.access(join(dir, '.iris', 'settings.json'))).rejects.toThrow();
  });

  it('a confirmed sync upgrades a pristine older block and reports it', async () => {
    await fs.writeFile(join(dir, 'AGENTS.md'), `# Intro\n\n${olderBlock}`, 'utf8');
    const synced = await pm.syncAllPromptEntries();
    expect(synced.lastSync).toEqual({
      upgraded: [{ path: 'AGENTS.md', from: OLDER }],
      skippedNewer: [],
    });
    expect(await readAgents()).toBe(`# Intro\n\n${buildSoftwareBlock()}`);
  });

  it('a confirmed sync restores hand edits', async () => {
    const edited = (await readAgents()).replace('Workspaces and Directory Structure', 'My own semantics');
    await fs.writeFile(join(dir, 'AGENTS.md'), edited, 'utf8');
    expect((await pm.softwarePromptState()).entries[0]?.state).toBe('modified');
    await pm.syncAllPromptEntries();
    expect(classifySoftwareBlock(await readAgents()).state).toBe('ok');
  });

  it('never overwrites a block written by a newer Iris, even on explicit repair', async () => {
    await fs.writeFile(join(dir, 'AGENTS.md'), `# Intro\n\n${newerBlock}`, 'utf8');
    const state = await pm.softwarePromptState();
    expect(state.entries[0]).toMatchObject({ state: 'newer', diskVersion: NEWER });
    expect(state.compatibility).toMatchObject({
      requiresNewerApp: true,
      softwarePrompt: { disk: NEWER, supported: SOFTWARE_PROMPT_VERSION },
    });

    const repaired = await pm.syncAllPromptEntries();
    expect(repaired.lastSync?.skippedNewer).toEqual(['AGENTS.md']);
    await pm.syncSoftwareEntry('AGENTS.md');
    expect(await readAgents()).toBe(`# Intro\n\n${newerBlock}`);
  });

  it('keeps syncing the project layer next to a newer software block', async () => {
    await fs.writeFile(join(dir, 'AGENTS.md'), newerBlock, 'utf8');
    const settings = await readProjectSettings(dir);
    await pm.syncProjectPrompt('Use pnpm.', settings.revision);
    const agents = await readAgents();
    expect(agents.startsWith(newerBlock)).toBe(true);
    expect(agents).toContain('<iris-project>\nUse pnpm.\n</iris-project>');
  });

  it('honors a newer settings.json high-water mark even when the entry was reset', async () => {
    await writeSettingsField({ softwarePrompt: { version: NEWER, writtenBy: '99.0.0' } });
    await fs.writeFile(join(dir, 'AGENTS.md'), olderBlock, 'utf8');

    const state = await pm.softwarePromptState();
    expect(state.compatibility).toMatchObject({
      requiresNewerApp: true,
      softwarePrompt: { disk: NEWER, writtenBy: '99.0.0' },
    });
    const synced = await pm.syncAllPromptEntries();
    expect(synced.lastSync?.skippedNewer).toEqual(['AGENTS.md']);
    expect(await readAgents()).toBe(olderBlock);
    // An older build never lowers the mark.
    expect((await readProjectSettingsVersions(dir)).softwarePrompt.version).toBe(NEWER);
  });

  it('downgrades only on an explicit request and resets the high-water mark', async () => {
    await writeSettingsField({ softwarePrompt: { version: NEWER, writtenBy: '99.0.0' } });
    await fs.writeFile(join(dir, 'AGENTS.md'), newerBlock, 'utf8');

    const state = await pm.syncSoftwareEntry('AGENTS.md', { allowDowngrade: true });
    expect(await readAgents()).toBe(buildSoftwareBlock());
    expect(state.entries[0]?.state).toBe('ok');
    expect((await readProjectSettingsVersions(dir)).softwarePrompt).toEqual({
      version: SOFTWARE_PROMPT_VERSION,
      writtenBy: '9.9.9',
    });
    expect(state.compatibility.requiresNewerApp).toBe(false);
  });

  it('reports newer settings schema and layout versions without downgrading them', async () => {
    await writeSettingsField({ layoutVersion: 99 });
    const state = await pm.softwarePromptState();
    expect(state.compatibility).toMatchObject({
      requiresNewerApp: true,
      layoutVersion: { disk: 99 },
    });
    await pm.initIris();
    expect((await readProjectSettingsVersions(dir)).layoutVersion).toBe(99);

    await writeSettingsField({ version: 2 });
    const settings = await readProjectSettings(dir);
    expect(settings.error).toMatch(/newer Iris/);
    expect((await pm.softwarePromptState()).compatibility.settingsVersion).toEqual({
      disk: 2,
      supported: 1,
    });
  });
});
