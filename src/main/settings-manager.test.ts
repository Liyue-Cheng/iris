import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AGENT_PRESETS, type DeepPartial, type Settings } from '@shared/types';
import type { JsonStore } from './persistence';
import { DEFAULT_THEME } from '@shared/theme-catalog';
import {
  addRecentRoot,
  deepMerge,
  DEFAULT_SETTINGS,
  MAX_RECENT_ROOTS,
  normalizeAgentSettings,
  projectRootsForStartup,
  removeRecentRoot,
  SettingsManager,
  validateSettings,
} from './settings-manager';

describe('title bar settings', () => {
  it('migrates update checks and persists the opt-out across windows', () => {
    expect(deepMerge(DEFAULT_SETTINGS, { behavior: { confirmOnQuit: false } }).behavior.autoCheckUpdates).toBe(true);
    const store = { set: vi.fn() } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    const changed = vi.fn();
    manager.on('settingsChanged', changed);
    manager.update({ behavior: { autoCheckUpdates: false } });
    expect(store.set).toHaveBeenCalledWith(expect.objectContaining({ behavior: expect.objectContaining({ autoCheckUpdates: false }) }));
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ changedKeys: ['behavior.autoCheckUpdates'] }));
    expect(() => manager.update({ behavior: { autoCheckUpdates: 'yes' } } as unknown as DeepPartial<Settings>)).toThrow();
    expect(manager.get().behavior.autoCheckUpdates).toBe(false);
  });
  it('migrates an older appearance and accepts each explicit style', () => {
    const merged = deepMerge(DEFAULT_SETTINGS, { appearance: { uiZoom: 1.25 } });
    expect(merged.appearance.titleBarStyle).toBe('system');
    for (const titleBarStyle of ['system', 'macos', 'windows'] as const) {
      expect(() => validateSettings(deepMerge(merged, { appearance: { titleBarStyle } }))).not.toThrow();
    }
  });

  it('rejects unknown styles without changing settings', () => {
    const store = { set: vi.fn() } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    expect(() => manager.update({ appearance: { titleBarStyle: 'bad' } } as unknown as DeepPartial<Settings>)).toThrow();
    expect(manager.get().appearance.titleBarStyle).toBe('system');
    expect(store.set).not.toHaveBeenCalled();
  });

  it('persists and broadcasts a style change for all windows', () => {
    const store = { set: vi.fn() } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    const changed = vi.fn();
    manager.on('settingsChanged', changed);
    manager.update({ appearance: { titleBarStyle: 'macos' } });
    expect(store.set).toHaveBeenCalledWith(expect.objectContaining({ appearance: expect.objectContaining({ titleBarStyle: 'macos' }) }));
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ changedKeys: ['appearance.titleBarStyle'] }));
  });
});

describe('agent launcher settings', () => {
  it('strips legacy behavior fields without changing launcher identity or order', () => {
    const legacy = structuredClone(DEFAULT_SETTINGS) as Settings;
    legacy.agents = [
      {
        id: 'codex-work',
        label: 'codex work',
        command: 'codex --profile work',
        injection: 'none',
        onExit: 'close',
      },
      {
        id: 'shell',
        label: 'terminal',
        command: '',
        injection: 'hook',
      },
    ] as unknown as Settings['agents'];

    const normalized = normalizeAgentSettings(legacy);

    expect(normalized.agents).toEqual([
      {
        id: 'codex-work',
        label: 'codex work',
        command: 'codex --profile work',
      },
      { id: 'shell', label: 'terminal', command: '' },
    ]);
    expect(() => validateSettings(normalized)).not.toThrow();
  });

  it('keeps presets independent from the five-item initial launcher list', () => {
    expect(DEFAULT_SETTINGS.agents.map((agent) => agent.id)).toEqual([
      'claude',
      'codex',
      'antigravity',
      'deepseek-harness',
      'shell',
    ]);
    expect(AGENT_PRESETS.map((preset) => preset.id)).toContain('pi');
    expect(AGENT_PRESETS.length).toBeGreaterThan(DEFAULT_SETTINGS.agents.length);
    expect(DEFAULT_SETTINGS.agents.find((agent) => agent.id === 'antigravity'))
      .toEqual({ id: 'antigravity', label: 'Antigravity', command: 'agy' });
    expect(DEFAULT_SETTINGS.agents.find((agent) => agent.id === 'deepseek-harness'))
      .toEqual({ id: 'deepseek-harness', label: 'DeepSeek Harness', command: 'dsh --profile tui' });
  });

  it('migrates the untouched Gemini default, preserving identity and order, and persists once', async () => {
    const legacy = structuredClone(DEFAULT_SETTINGS);
    legacy.agents[2] = { id: 'gemini', label: 'gemini', command: 'gemini' };
    const store = {
      load: vi.fn(async () => ({ value: legacy, source: 'main' as const })),
      set: vi.fn(),
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    await manager.initialize();
    const expected = structuredClone(legacy.agents).map((agent) => ({
      ...agent,
      statusProtocol:
        agent.statusProtocol ?? (agent.id === 'claude' || agent.id === 'codex' ? 'osc7501' : 'activity'),
    }));
    expected[2] = { id: 'gemini', label: 'Antigravity', command: 'agy', statusProtocol: 'activity' };
    expect(manager.get().agents).toEqual(expected);
    expect(store.set).toHaveBeenCalledWith(expect.objectContaining({ agents: expected }));
    legacy.agents = expected;
    vi.mocked(store.set).mockClear();
    await manager.initialize();
    expect(store.set).not.toHaveBeenCalled();
  });

  it('migrates the untouched Codex launcher to a session-local server and persists once', async () => {
    expect(AGENT_PRESETS.find((agent) => agent.id === 'codex')?.command).toBe('codex --no-daemon');
    const legacy = structuredClone(DEFAULT_SETTINGS);
    legacy.agents = legacy.agents.map((agent) => ({
      ...agent,
      command: agent.id === 'codex' ? 'codex' : agent.command,
      statusProtocol: agent.statusProtocol ?? 'activity',
    }));
    const store = {
      load: vi.fn(async () => ({ value: legacy, source: 'main' as const })),
      set: vi.fn(),
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    await manager.initialize();
    const expected = legacy.agents.map((agent) => agent.id === 'codex'
      ? { ...agent, command: 'codex --no-daemon' }
      : agent);
    expect(manager.get().agents).toEqual(expected);
    expect(store.set).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agents: expected }));
    legacy.agents = expected;
    vi.mocked(store.set).mockClear();
    await manager.initialize();
    expect(store.set).not.toHaveBeenCalled();
  });

  it.each([
    [{ id: 'codex', label: 'My Codex', command: 'codex', statusProtocol: 'osc7501' }],
    [{ id: 'codex', label: 'codex', command: 'codex --profile work', statusProtocol: 'osc7501' }],
    [{ id: 'codex', label: 'codex', command: 'codex --no-daemon', statusProtocol: 'osc7501' }],
    [{ id: 'custom', label: 'codex', command: 'codex', statusProtocol: 'activity' }],
    [{ id: 'shell', label: 'terminal', command: '', statusProtocol: 'activity' }],
  ])('preserves customized or removed Codex launchers: %j', async (...agents) => {
    const saved = { ...structuredClone(DEFAULT_SETTINGS), agents };
    const store = {
      load: vi.fn(async () => ({ value: saved, source: 'main' as const })),
      set: vi.fn(),
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    await manager.initialize();
    expect(manager.get().agents).toEqual(agents);
    expect(store.set).not.toHaveBeenCalled();
  });

  it.each([
    [{ id: 'gemini', label: 'My Gemini', command: 'gemini' }],
    [{ id: 'gemini', label: 'gemini', command: 'gemini --model custom' }],
    [{ id: 'custom', label: 'gemini', command: 'gemini' }],
    [{ id: 'shell', label: 'terminal', command: '' }],
  ])('preserves customized or removed Gemini launchers: %j', async (...agents) => {
    const saved = { ...structuredClone(DEFAULT_SETTINGS), agents };
    const store = {
      load: vi.fn(async () => ({ value: saved, source: 'main' as const })),
      set: vi.fn(),
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    await manager.initialize();
    expect(manager.get().agents).toEqual(
      agents.map((agent) => ({
        ...agent,
        statusProtocol: agent.id === 'claude' || agent.id === 'codex' ? 'osc7501' : 'activity',
      })),
    );
    // The status-source migration is the only rewrite.
    expect(store.set).toHaveBeenCalledTimes(1);
  });

  it('persists the normalized launcher list when loading a legacy main file', async () => {
    const legacy = structuredClone(DEFAULT_SETTINGS);
    legacy.agents = [
      {
        id: 'codex',
        label: 'codex',
        command: 'codex',
        injection: 'hook',
        onExit: 'close',
      },
    ] as unknown as Settings['agents'];
    const set = vi.fn();
    const store = {
      load: vi.fn(async () => ({ value: legacy, source: 'main' as const })),
      set,
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);

    await expect(manager.initialize()).resolves.toBe('main');

    expect(manager.get().agents).toEqual([
      { id: 'codex', label: 'codex', command: 'codex --no-daemon', statusProtocol: 'osc7501' },
    ]);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({
      agents: [{ id: 'codex', label: 'codex', command: 'codex --no-daemon', statusProtocol: 'osc7501' }],
    }));
  });
});

describe('unknown theme fallback', () => {
  it.each(['ubuntu', 'windows-terminal', 'fairyfloss', 'tokyo-night-day', 'light-pink', 'unknown-theme', '', 'constructor'])('loads %s as the default and persists the correction', async (theme) => {
    const legacy = structuredClone(DEFAULT_SETTINGS);
    legacy.appearance.theme = theme as Settings['appearance']['theme'];
    legacy.appearance.terminalFontSize = 17;
    const set = vi.fn();
    const store = {
      load: vi.fn(async () => ({ value: legacy, source: 'main' as const })),
      set,
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);

    await manager.initialize();

    expect(manager.get().appearance.theme).toBe(DEFAULT_THEME);
    expect(manager.get().appearance.terminalFontSize).toBe(17);
    expect(set).toHaveBeenCalledWith(manager.get());
  });

  it('keeps an existing theme without rewriting the settings', async () => {
    const saved = structuredClone(DEFAULT_SETTINGS);
    saved.appearance.theme = 'saas-dark';
    // A file written by this version already carries every launcher's choice.
    saved.agents = saved.agents.map((agent) => ({
      ...agent,
      statusProtocol: agent.statusProtocol ?? 'activity',
    }));
    const set = vi.fn();
    const store = {
      load: vi.fn(async () => ({ value: saved, source: 'main' as const })),
      set,
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    await manager.initialize();
    expect(manager.get().appearance.theme).toBe('saas-dark');
    expect(set).not.toHaveBeenCalled();
  });

  it('also falls back and broadcasts when an update names an unknown theme', () => {
    const set = vi.fn();
    const manager = new SettingsManager({ set } as unknown as JsonStore<Settings>);
    manager.update({ appearance: { theme: 'saas-dark' } });
    const changed = vi.fn();
    manager.on('settingsChanged', changed);
    manager.update({ appearance: { theme: 'unknown-theme' } } as unknown as DeepPartial<Settings>);
    expect(manager.get().appearance.theme).toBe(DEFAULT_THEME);
    expect(set).toHaveBeenLastCalledWith(manager.get());
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ changedKeys: ['appearance.theme'] }));
  });
});

describe('theme font settings', () => {
  it('follows the theme font by default', () => {
    expect(DEFAULT_SETTINGS.appearance.uiFontFamily).toBe('');
    expect(() => validateSettings(structuredClone(DEFAULT_SETTINGS))).not.toThrow();
  });

  it('migrates the old built-in UI font default to follow-theme and persists it', async () => {
    const legacy = structuredClone(DEFAULT_SETTINGS);
    legacy.appearance.uiFontFamily = "'LXGW WenKai', system-ui, sans-serif";
    const set = vi.fn();
    const store = {
      load: vi.fn(async () => ({ value: legacy, source: 'main' as const })),
      set,
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);

    await manager.initialize();

    expect(manager.get().appearance.uiFontFamily).toBe('');
    expect(set).toHaveBeenCalled();
  });

  it('keeps a user-chosen UI font as an override', async () => {
    const custom = structuredClone(DEFAULT_SETTINGS);
    custom.appearance.uiFontFamily = "'Inter', sans-serif";
    const store = {
      load: vi.fn(async () => ({ value: custom, source: 'main' as const })),
      set: vi.fn(),
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);

    await manager.initialize();

    expect(manager.get().appearance.uiFontFamily).toBe("'Inter', sans-serif");
  });
});

describe('experimental feature settings', () => {
  it('keeps Iris Agent disabled by default and when loading older settings', () => {
    expect(DEFAULT_SETTINGS.experimental.irisAgent).toBe(false);
    const legacy = structuredClone(DEFAULT_SETTINGS) as Partial<Settings>;
    delete legacy.experimental;

    const merged = deepMerge(DEFAULT_SETTINGS, legacy as DeepPartial<Settings>);

    expect(merged.experimental.irisAgent).toBe(false);
    expect(() => validateSettings(merged)).not.toThrow();
  });

  it('requires the Iris Agent feature flag to be boolean', () => {
    const invalid = structuredClone(DEFAULT_SETTINGS);
    invalid.experimental.irisAgent = 'yes' as unknown as boolean;

    expect(() => validateSettings(invalid)).toThrow(/experimental\.irisAgent must be a boolean/);
  });

  it('accepts a valid remembered Iris Agent default model and rejects malformed ones', () => {
    const valid = structuredClone(DEFAULT_SETTINGS);
    valid.experimental.irisAgentDefaultModel = { provider: 'openai', modelId: 'gpt-5' };
    expect(() => validateSettings(valid)).not.toThrow();

    const missingModelId = structuredClone(DEFAULT_SETTINGS);
    missingModelId.experimental.irisAgentDefaultModel = {
      provider: 'openai',
    } as Settings['experimental']['irisAgentDefaultModel'];
    expect(() => validateSettings(missingModelId)).toThrow(/irisAgentDefaultModel/);

    const emptyProvider = structuredClone(DEFAULT_SETTINGS);
    emptyProvider.experimental.irisAgentDefaultModel = { provider: '', modelId: 'gpt-5' };
    expect(() => validateSettings(emptyProvider)).toThrow(/irisAgentDefaultModel/);
  });
});

describe('recent project settings', () => {
  it('adds older settings files with an empty recentRoots default', () => {
    const legacy = structuredClone(DEFAULT_SETTINGS) as Settings;
    delete (legacy as Partial<Settings>).locale;
    delete (legacy.project as Partial<Settings['project']>).recentRoots;
    const legacyBehavior = legacy.behavior as Partial<Settings['behavior']>;
    delete legacyBehavior.editorAutosave;
    delete legacyBehavior.editorAutosaveDelayMs;
    delete legacyBehavior.editorSaveOnBlur;
    delete legacyBehavior.editorConflictPolicy;
    delete legacyBehavior.terminalDocDrop;
    delete legacyBehavior.autoCheckTodosOnDone;

    const merged = deepMerge(DEFAULT_SETTINGS, legacy as DeepPartial<Settings>);

    expect(merged.project.recentRoots).toEqual([]);
    expect(merged.locale).toBe('system');
    expect(merged.behavior.restoreProjectsOnStartup).toBe(false);
    expect(merged.behavior.editorAutosave).toBe(true);
    expect(merged.behavior.editorAutosaveDelayMs).toBe(1500);
    expect(merged.behavior.editorSaveOnBlur).toBe(true);
    expect(merged.behavior.editorConflictPolicy).toBe('ask');
    expect(merged.behavior.terminalDocDrop).toBe('content');
    expect(merged.behavior.autoCheckTodosOnDone).toBe(false);
    expect(() => validateSettings(merged)).not.toThrow();
  });

  it('retires whole-project command trust on load and never lets a settings update restore it', async () => {
    const root = resolve('fixtures', 'trusted-project');
    const legacy = structuredClone(DEFAULT_SETTINGS) as Settings & { project: { commandTrust?: unknown } };
    legacy.project.commandTrust = { [root]: 'a'.repeat(64), 'relative/project': 'b'.repeat(64) };
    const store = {
      load: vi.fn(async () => ({ value: legacy, source: 'main' as const })),
      set: vi.fn(),
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    await manager.initialize();

    // Roots are handed over for a one-time explanation; no trust survives.
    expect(manager.legacyCommandTrustRoots()).toEqual([root]);
    expect(manager.get().project).not.toHaveProperty('commandTrust');
    expect(vi.mocked(store.set).mock.calls.at(-1)?.[0].project).not.toHaveProperty('commandTrust');

    manager.update({ project: { commandTrust: { [root]: 'a'.repeat(64) } } } as unknown as DeepPartial<Settings>);
    expect(manager.get().project).not.toHaveProperty('commandTrust');
    expect(() => validateSettings({ ...manager.get(), project: { ...manager.get().project, commandTrust: {} } } as Settings))
      .toThrow(/commandTrust/);
  });

  it('starts on welcome by default and restores roots only when enabled', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.project.lastRoot = resolve('fixtures', 'legacy-project');
    settings.project.openRoots = [
      resolve('fixtures', 'first-project'),
      resolve('fixtures', 'second-project'),
    ];

    expect(projectRootsForStartup(settings)).toEqual([]);

    settings.behavior.restoreProjectsOnStartup = true;
    expect(projectRootsForStartup(settings)).toEqual(settings.project.openRoots);

    settings.project.openRoots = [];
    expect(projectRootsForStartup(settings)).toEqual([settings.project.lastRoot]);
  });

  it('accepts only supported locale preferences', () => {
    for (const locale of ['system', 'zh-CN', 'en-US'] as const) {
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.locale = locale;
      expect(() => validateSettings(settings)).not.toThrow();
    }

    const invalid = structuredClone(DEFAULT_SETTINGS);
    invalid.locale = 'zh-TW' as Settings['locale'];
    expect(() => validateSettings(invalid)).toThrow(/locale=.*invalid/);
  });

  it('accepts only supported terminal document drop modes', () => {
    for (const mode of ['path', 'content'] as const) {
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.behavior.terminalDocDrop = mode;
      expect(() => validateSettings(settings)).not.toThrow();
    }

    const invalid = structuredClone(DEFAULT_SETTINGS);
    invalid.behavior.terminalDocDrop = 'clipboard' as Settings['behavior']['terminalDocDrop'];
    expect(() => validateSettings(invalid)).toThrow(/terminalDocDrop=.*path or content/);
  });

  it('defaults older settings to the layered pane style and accepts only known styles', () => {
    const { paneStyle: _omitted, ...olderAppearance } = DEFAULT_SETTINGS.appearance;
    const merged = deepMerge(DEFAULT_SETTINGS, {
      appearance: olderAppearance,
    } as DeepPartial<Settings>);
    expect(merged.appearance.paneStyle).toBe('layered');

    for (const style of ['cards', 'layered', 'columns', 'floating'] as const) {
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.appearance.paneStyle = style;
      expect(() => validateSettings(settings)).not.toThrow();
    }

    const invalid = structuredClone(DEFAULT_SETTINGS);
    invalid.appearance.paneStyle = 'grid' as Settings['appearance']['paneStyle'];
    expect(() => validateSettings(invalid)).toThrow(/paneStyle=.*cards, layered, columns or floating/);
  });

  it('requires the automatic Done checkbox setting to be boolean', () => {
    const invalid = structuredClone(DEFAULT_SETTINGS);
    invalid.behavior.autoCheckTodosOnDone = 'yes' as unknown as boolean;
    expect(() => validateSettings(invalid)).toThrow(/autoCheckTodosOnDone must be a boolean/);
  });

  it('moves a duplicate to the front and normalizes its path', () => {
    const first = resolve('fixtures', 'first-project');
    const second = resolve('fixtures', 'second-project');
    const duplicate = process.platform === 'win32' ? first.toUpperCase() : first;

    const result = addRecentRoot([first, second], duplicate);

    expect(result).toHaveLength(2);
    expect(result[0]).toBe(resolve(duplicate));
    expect(result[1]).toBe(resolve(second));
  });

  it('keeps only the ten most recently opened projects', () => {
    let roots: string[] = [];
    for (let i = 0; i < MAX_RECENT_ROOTS + 3; i += 1) {
      roots = addRecentRoot(roots, resolve('fixtures', `project-${i}`));
    }

    expect(roots).toHaveLength(MAX_RECENT_ROOTS);
    expect(roots[0]).toBe(resolve('fixtures', `project-${MAX_RECENT_ROOTS + 2}`));
    expect(roots).not.toContain(resolve('fixtures', 'project-0'));
  });

  it('removes only the matching recent project', () => {
    const first = resolve('fixtures', 'first-project');
    const second = resolve('fixtures', 'second-project');
    const target = process.platform === 'win32' ? first.toUpperCase() : first;

    expect(removeRecentRoot([first, second], target)).toEqual([second]);
  });
});

describe('program status source per launcher', () => {
  it('defaults the two protocol-speaking CLIs to OSC 7501', () => {
    expect(DEFAULT_SETTINGS.agents.find((agent) => agent.id === 'claude'))
      .toMatchObject({ statusProtocol: 'osc7501' });
    expect(DEFAULT_SETTINGS.agents.find((agent) => agent.id === 'codex'))
      .toMatchObject({ statusProtocol: 'osc7501' });
    // Unknown commands keep the safe default: the output heuristic.
    expect(DEFAULT_SETTINGS.agents.find((agent) => agent.id === 'antigravity')?.statusProtocol)
      .toBeUndefined();
  });

  it('fills the status source on load for files written before the field existed', async () => {
    const legacy = structuredClone(DEFAULT_SETTINGS);
    legacy.agents = [
      { id: 'claude', label: 'claude', command: 'claude' },
      { id: 'shell', label: 'terminal', command: '' },
    ];
    const store = {
      load: vi.fn(async () => ({ value: legacy, source: 'main' as const })),
      set: vi.fn(),
    } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    await manager.initialize();
    expect(manager.get().agents).toEqual([
      { id: 'claude', label: 'claude', command: 'claude', statusProtocol: 'osc7501' },
      { id: 'shell', label: 'terminal', command: '', statusProtocol: 'activity' },
    ]);
    expect(store.set).toHaveBeenCalledWith(expect.objectContaining({ agents: manager.get().agents }));
  });

  it('keeps an explicit choice through normalization and rejects unknown values', () => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.agents = [
      { id: 'custom', label: 'custom', command: 'custom', statusProtocol: 'activity' },
    ];
    expect(normalizeAgentSettings(settings).agents[0])
      .toEqual({ id: 'custom', label: 'custom', command: 'custom', statusProtocol: 'activity' });
    settings.agents = [
      { id: 'custom', label: 'custom', command: 'custom', statusProtocol: 'telnet' as never },
    ];
    expect(() => validateSettings(settings)).toThrow(/statusProtocol/);
  });
});

describe('notification settings', () => {
  it('defaults to restrained notifications for explicit signals', () => {
    expect(DEFAULT_SETTINGS.notifications).toEqual({
      enabled: true,
      onAttention: true,
      onError: true,
      onDone: true,
      doneMinSeconds: 30,
      flashTaskbar: true,
      sound: true,
    });
  });

  it('accepts valid changes and rejects malformed ones without committing', () => {
    const store = { set: vi.fn() } as unknown as JsonStore<Settings>;
    const manager = new SettingsManager(store);
    manager.update({ notifications: { onDone: false, doneMinSeconds: 0 } });
    expect(manager.get().notifications).toMatchObject({ onDone: false, doneMinSeconds: 0, enabled: true });

    expect(() => manager.update({ notifications: { doneMinSeconds: -1 } })).toThrow(/doneMinSeconds/);
    expect(() => manager.update({ notifications: { doneMinSeconds: 3601 } })).toThrow(/doneMinSeconds/);
    expect(() => manager.update({ notifications: { enabled: 'yes' as unknown as boolean } })).toThrow(/notifications.enabled/);
    expect(() => manager.update({ notifications: { sound: 1 as unknown as boolean } })).toThrow(/notifications.sound/);
    expect(manager.get().notifications.doneMinSeconds).toBe(0);
  });

  it('fills the section for settings files written before it existed', () => {
    const legacy = structuredClone(DEFAULT_SETTINGS) as Partial<Settings>;
    delete legacy.notifications;
    const merged = deepMerge(DEFAULT_SETTINGS, legacy as DeepPartial<Settings>);
    expect(() => validateSettings(merged)).not.toThrow();
    expect(merged.notifications.enabled).toBe(true);
  });
});

describe('left pane running-sessions settings', () => {
  it('fills defaults for older files and rejects invalid values', () => {
    const older = deepMerge(DEFAULT_SETTINGS, { appearance: { uiZoom: 1.1 } });
    expect(older.appearance.leftPane.runningSessions).toEqual({
      enabled: true,
      include: {
        blocked: true,
        working: true,
        idle: false,
        error: false,
        done: false,
        unreportedActive: false,
        unreportedIdle: false,
      },
      show: 'hidden',
      maxRows: 5,
    });
    expect(() => validateSettings(older)).not.toThrow();
    expect(older.appearance.leftPane).toMatchObject({
      headerLayout: 'compact',
      showNewWorkspace: true,
    });
    const pane = (patch: Record<string, unknown>): Settings =>
      deepMerge(DEFAULT_SETTINGS, { appearance: { leftPane: patch } } as unknown as DeepPartial<Settings>);
    expect(() => validateSettings(pane({ headerLayout: 'tabs' }))).toThrow();
    expect(() => validateSettings(pane({ showNewWorkspace: 'no' }))).toThrow();
    expect(() => validateSettings(pane({ headerLayout: 'views', showNewWorkspace: false }))).not.toThrow();
    const bad = (patch: Record<string, unknown>): Settings =>
      deepMerge(DEFAULT_SETTINGS, {
        appearance: { leftPane: { runningSessions: patch } },
      } as unknown as DeepPartial<Settings>);
    expect(() => validateSettings(bad({ include: { idle: 'yes' } }))).toThrow();
    expect(() => validateSettings(bad({ include: ['working'] }))).toThrow();
    expect(() => validateSettings(bad({ maxRows: 0 }))).toThrow();
    expect(() => validateSettings(bad({ maxRows: 21 }))).toThrow();
    expect(() => validateSettings(bad({ maxRows: 2.5 }))).toThrow();
    expect(() => validateSettings(bad({ show: 'visible' }))).toThrow();
    expect(() => validateSettings(bad({ show: 'all' }))).not.toThrow();
    expect(() => validateSettings(bad({ include: { unreportedActive: true, done: true }, maxRows: 20 }))).not.toThrow();
  });
});
