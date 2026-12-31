import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTempDataDir, removeTempDataDir } from './persistence';
import { commandDigest } from './command-trust';
import {
  MAX_PROJECT_SETTINGS_BYTES,
  MISSING_PROJECT_SETTINGS_REVISION,
  ProjectSettingsError,
  readProjectSettings,
  updateProjectPrompt,
  updateProjectEntries,
  updateProjectToolbar,
} from './project-settings';

describe('project settings', () => {
  let root: string;

  beforeEach(async () => {
    root = await createTempDataDir('iris-project-settings-');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeTempDataDir(root);
  });

  it('projects a missing file as empty defaults without creating it', async () => {
    const snapshot = await readProjectSettings(root);
    expect(snapshot).toMatchObject({
      exists: false,
      revision: MISSING_PROJECT_SETTINGS_REVISION,
      error: null,
      settings: {
        version: 1,
        prompts: { project: '' },
        agentContext: { entries: ['AGENTS.md'] },
        toolbar: { actions: [] },
      },
    });
    await expect(fs.access(join(root, '.iris', 'settings.json'))).rejects.toThrow();
  });

  it('normalizes display fields while preserving command whitespace and unknown settings', async () => {
    await fs.mkdir(join(root, '.iris'));
    await fs.writeFile(
      join(root, '.iris', 'settings.json'),
      `${JSON.stringify({ version: 1, prompts: { project: 'Keep me' }, toolbar: { future: true } })}\n`,
      'utf8',
    );
    const before = await readProjectSettings(root);
    const after = await updateProjectToolbar(
      root,
      [
        {
          id: 'start-dev',
          icon: 'rocket',
          description: ' Start dev ',
          command: ' npm run dev ',
          terminal: 'iris',
        },
      ],
      before.revision,
    );

    expect(after.settings.toolbar.actions).toEqual([
      { id: 'start-dev', icon: 'rocket', description: 'Start dev', command: ' npm run dev ', terminal: 'iris' },
    ]);
    const disk = JSON.parse(await fs.readFile(join(root, '.iris', 'settings.json'), 'utf8')) as {
      prompts: { project: string };
      toolbar: { future: boolean };
    };
    expect(disk.prompts.project).toBe('Keep me');
    expect(disk.toolbar.future).toBe(true);
  });

  it('keeps distinct command digests through a disk round trip and rejects blank input', async () => {
    const action = { id: 'run', icon: 'play', description: 'Run', command: 'echo hello', terminal: 'iris' } as const;
    const commands = ['echo hello', ' echo hello', 'echo hello ', '\techo hello\r\n'];
    const saved = await updateProjectToolbar(root, commands.map((command, i) => ({ ...action, id: `run-${i}`, command })),
      MISSING_PROJECT_SETTINGS_REVISION);
    const actions = (await readProjectSettings(root)).settings.toolbar.actions;
    expect(actions.map(entry => entry.command)).toEqual(commands);
    expect(new Set(actions.map(commandDigest)).size).toBe(commands.length);
    for (const command of [' \t\n', 'x'.padEnd(4097)]) {
      await expect(updateProjectToolbar(root, [{ ...action, command }], saved.revision))
        .rejects.toMatchObject({ code: 'InvalidSettings' });
    }
    expect((await readProjectSettings(root)).revision).toBe(saved.revision);
  });

  it('rejects a stale revision without changing disk', async () => {
    const first = await updateProjectToolbar(
      root,
      [{ id: 'run', icon: 'play', description: 'First', command: 'one', terminal: 'iris' }],
      MISSING_PROJECT_SETTINGS_REVISION,
    );
    await updateProjectToolbar(
      root,
      [{ id: 'run', icon: 'play', description: 'Second', command: 'two', terminal: 'iris' }],
      first.revision,
    );

    await expect(
      updateProjectToolbar(
        root,
        [{ id: 'run', icon: 'play', description: 'Stale', command: 'three', terminal: 'iris' }],
        first.revision,
      ),
    ).rejects.toMatchObject({ code: 'WriteConflict' } satisfies Partial<ProjectSettingsError>);
    expect((await readProjectSettings(root)).settings.toolbar.actions[0]?.description).toBe('Second');
  });

  it('rejects a stale project-prompt draft without overwriting the newer window', async () => {
    const baseline = await readProjectSettings(root);
    const firstWindow = await updateProjectPrompt(root, 'First window', baseline.revision);
    const secondWindow = await updateProjectPrompt(root, 'Second window', firstWindow.revision);

    await expect(
      updateProjectPrompt(root, 'Stale first-window draft', firstWindow.revision),
    ).rejects.toMatchObject({ code: 'WriteConflict' } satisfies Partial<ProjectSettingsError>);
    expect((await readProjectSettings(root)).settings.prompts.project).toBe('Second window');
    expect(secondWindow.revision).not.toBe(firstWindow.revision);
  });

  it('persists an explicit deduplicated entry list and requires AGENTS.md', async () => {
    const baseline = await readProjectSettings(root);
    const snapshot = await updateProjectEntries(
      root,
      ['AGENTS.md', 'CLAUDE.md', 'CLAUDE.md'],
      baseline.revision,
    );
    expect(snapshot.settings.agentContext.entries).toEqual(['AGENTS.md', 'CLAUDE.md']);
    expect(snapshot.entryListExplicit).toBe(true);

    await expect(
      updateProjectEntries(root, ['CLAUDE.md'], snapshot.revision),
    ).rejects.toMatchObject({ code: 'InvalidSettings' } satisfies Partial<ProjectSettingsError>);
  });

  it('rejects unsupported projection targets from project settings', async () => {
    const baseline = await readProjectSettings(root);
    await expect(
      updateProjectEntries(root, ['AGENTS.md', '../outside.md'], baseline.revision),
    ).rejects.toMatchObject({ code: 'InvalidSettings' } satisfies Partial<ProjectSettingsError>);
  });

  it('validates prompts.project without overwriting invalid JSON shapes', async () => {
    await fs.mkdir(join(root, '.iris'));
    const path = join(root, '.iris', 'settings.json');
    await fs.writeFile(
      path,
      `${JSON.stringify({ version: 1, prompts: { project: 42 }, toolbar: { actions: [] } })}\n`,
      'utf8',
    );
    const snapshot = await readProjectSettings(root);
    expect(snapshot.error).toBe('prompts.project must be a string');
    await expect(
      updateProjectPrompt(root, 'Do not write', snapshot.revision),
    ).rejects.toMatchObject({ code: 'InvalidSettings' } satisfies Partial<ProjectSettingsError>);
    expect(JSON.parse(await fs.readFile(path, 'utf8')).prompts.project).toBe(42);
  });

  it('reports invalid actions while retaining valid actions in order', async () => {
    await fs.mkdir(join(root, '.iris'));
    await fs.writeFile(
      join(root, '.iris', 'settings.json'),
      `${JSON.stringify({
        version: 1,
        toolbar: {
          actions: [
            { id: 'valid', icon: 'rocket', description: 'Valid', command: 'run', terminal: 'system' },
            { id: 'unknown-icon', icon: 'not-a-real-icon', description: 'Unknown icon', command: 'run', terminal: 'iris' },
            { id: 'bad', icon: 'Bad Icon', description: '', command: '', terminal: 'elsewhere' },
            { id: 'also-valid', icon: 'git-branch', description: 'Also valid', command: 'git status', terminal: 'iris' },
          ],
        },
      })}\n`,
      'utf8',
    );

    const snapshot = await readProjectSettings(root);
    expect(snapshot.error).toBeNull();
    expect(snapshot.diagnostics).toHaveLength(2);
    expect(snapshot.settings.toolbar.actions.map((action) => action.description)).toEqual([
      'Valid',
      'Also valid',
    ]);
  });

  it('does not overwrite malformed JSON', async () => {
    await fs.mkdir(join(root, '.iris'));
    const path = join(root, '.iris', 'settings.json');
    await fs.writeFile(path, '{broken', 'utf8');
    const snapshot = await readProjectSettings(root);
    expect(snapshot.error).toContain('Invalid JSON');

    await expect(
      updateProjectToolbar(
        root,
        [{ id: 'run', icon: 'play', description: 'Run', command: 'run', terminal: 'iris' }],
        snapshot.revision,
      ),
    ).rejects.toMatchObject({ code: 'InvalidSettings' } satisfies Partial<ProjectSettingsError>);
    expect(await fs.readFile(path, 'utf8')).toBe('{broken');
  });

  it('round-trips restart identity and extension fields', async () => {
    const plain = { id: 'start', icon: 'play', description: 'Start', command: 'npm run dev', terminal: 'iris' } as const;
    const dev = { ...plain, id: 'dev-server', onRepeat: 'restart', future: true } as const;
    const first = await updateProjectToolbar(root, [plain, dev], MISSING_PROJECT_SETTINGS_REVISION);
    expect(first.settings.toolbar.actions).toEqual([plain, dev]);
    const next = await updateProjectToolbar(root, [...first.settings.toolbar.actions].reverse(), first.revision);
    expect(next.settings.toolbar.actions).toEqual([dev, plain]);
    const unchanged = await updateProjectToolbar(root, next.settings.toolbar.actions, next.revision);
    expect(unchanged.revision).toBe(next.revision);
    const external = { ...dev, terminal: 'system' } as const;
    await expect(updateProjectToolbar(root, [external], next.revision)).rejects.toMatchObject({ code: 'InvalidSettings' });
    const copies = await updateProjectToolbar(root, [dev, dev], next.revision);
    const ids = copies.settings.toolbar.actions.map(action => action.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids).not.toContain(dev.id);
  });

  it('persists unique IDs once across windows, keeping commands, ordering and extension fields', async () => {
    const action = { icon: 'play', description: ' Run ', command: ' npm run dev ', terminal: 'iris', future: 42 };
    const path = join(root, '.iris', 'settings.json');
    await fs.mkdir(join(root, '.iris'));
    const raw = { version: 1, extra: true, toolbar: { other: 1, actions: [action, action] } };
    await fs.writeFile(path, JSON.stringify(raw));
    const [first, second] = await Promise.all([readProjectSettings(root), readProjectSettings(root)]);
    expect(first).toEqual(second);
    expect(first.diagnostics).toEqual([]);
    const ids = first.settings.toolbar.actions.map(a => a.id);
    expect(new Set(ids).size).toBe(2);
    const disk = JSON.parse(await fs.readFile(path, 'utf8'));
    expect(disk).toEqual({ ...raw, toolbar: { other: 1, actions: ids.map(id => ({ ...action, id })) } });
    const reversed = await updateProjectToolbar(root, first.settings.toolbar.actions.slice().reverse(), first.revision);
    expect(reversed.settings.toolbar.actions.map(a => a.id)).toEqual(ids.reverse());
    expect(new Set(first.settings.toolbar.actions.map(commandDigest)).size).toBe(1);
  });

  it('re-reads an external edit made while preparing a repair', async () => {
    const path = join(root, '.iris', 'settings.json');
    await fs.mkdir(join(root, '.iris'));
    const action = { icon: 'play', description: 'Run', command: 'echo hi', terminal: 'iris' };
    await fs.writeFile(path, JSON.stringify({ version: 1, toolbar: { actions: [action] } }));
    const newer = JSON.stringify({ version: 1, toolbar: { actions: [{ ...action, id: 'external' }] } });
    const stat = await fs.lstat(path);
    vi.spyOn(fs, 'lstat').mockImplementationOnce(async () => {
      await fs.writeFile(path, newer);
      return stat;
    });
    const snapshot = await readProjectSettings(root);
    expect(snapshot.settings.toolbar.actions[0]?.id).toBe('external');
    expect(await fs.readFile(path, 'utf8')).toBe(newer);
  });

  it('keeps stable temporary IDs if settings cannot be written', async () => {
    const path = join(root, '.iris', 'settings.json');
    await fs.mkdir(join(root, '.iris'));
    const action = { icon: 'play', description: 'Run', command: 'echo hi', terminal: 'iris' };
    const text = JSON.stringify({ version: 1, toolbar: { actions: [action] } });
    await fs.writeFile(path, text);
    await fs.chmod(path, 0o444);
    try {
      const first = await readProjectSettings(root);
      expect(first.diagnostics.join()).toContain('temporary');
      expect(first.settings.toolbar.actions[0]?.id).toMatch(/^temp-/);
      expect(await readProjectSettings(root)).toEqual(first);
      expect(await fs.readFile(path, 'utf8')).toBe(text);
    } finally {
      await fs.chmod(path, 0o666);
    }
  });

  it('repairs only identity fields while keeping malformed commands for manual correction', async () => {
    const base = { icon: 'play', description: 'Start', command: 'npm run dev', terminal: 'iris' };
    const valid = { ...base, id: 'start' };
    const actions = [valid, ...[
      { id: 'dup' }, { id: 'dup', onRepeat: 'restart' }, {},
      { id: 'Bad id' }, { id: 'x'.repeat(65) }, { id: 'policy', onRepeat: 'other' },
      { id: 'external', terminal: 'system', onRepeat: 'restart' },
    ].map(fields => ({ ...base, ...fields }))];
    const path = join(root, '.iris', 'settings.json');
    await fs.mkdir(join(root, '.iris'));
    const text = JSON.stringify({ version: 1, toolbar: { actions } });
    await fs.writeFile(path, text);
    const snapshot = await readProjectSettings(root);
    expect(snapshot.diagnostics).toHaveLength(2);
    const repaired = snapshot.settings.toolbar.actions;
    expect(repaired[0]).toEqual(valid);
    expect(repaired).toHaveLength(6);
    expect(new Set(repaired.map(a => a.id)).size).toBe(6);
    for (const action of repaired.slice(1)) {
      expect(action.id).toMatch(/^[a-z0-9-]{36}$/);
    }
    expect(await readProjectSettings(root)).toEqual(snapshot);
    await expect(updateProjectToolbar(root, [], snapshot.revision)).rejects.toMatchObject({ code: 'InvalidSettings' });
    const saved = JSON.parse(await fs.readFile(path, 'utf8'));
    expect(saved.toolbar.actions.slice(6)).toEqual(actions.slice(6));
  });

  it('does not parse or overwrite an oversized settings file', async () => {
    await fs.mkdir(join(root, '.iris'));
    const path = join(root, '.iris', 'settings.json');
    const oversized = ' '.repeat(MAX_PROJECT_SETTINGS_BYTES + 1);
    await fs.writeFile(path, oversized, 'utf8');

    const snapshot = await readProjectSettings(root);
    expect(snapshot.error).toContain('byte limit');

    await expect(
      updateProjectToolbar(
        root,
        [{ id: 'run', icon: 'play', description: 'Run', command: 'run', terminal: 'iris' }],
        snapshot.revision,
      ),
    ).rejects.toMatchObject({ code: 'ReadFailed' } satisfies Partial<ProjectSettingsError>);
    expect((await fs.stat(path)).size).toBe(MAX_PROJECT_SETTINGS_BYTES + 1);
  });

  it('keeps the previous file intact and cleans the temp file when atomic rename fails', async () => {
    const initial = await updateProjectPrompt(
      root,
      'Durable value',
      MISSING_PROJECT_SETTINGS_REVISION,
    );
    const path = join(root, '.iris', 'settings.json');
    const before = await fs.readFile(path, 'utf8');
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('simulated interruption'));

    await expect(
      updateProjectPrompt(root, 'Interrupted value', initial.revision),
    ).rejects.toMatchObject({ code: 'WriteFailed' } satisfies Partial<ProjectSettingsError>);
    expect(await fs.readFile(path, 'utf8')).toBe(before);
    expect((await fs.readdir(join(root, '.iris'))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
