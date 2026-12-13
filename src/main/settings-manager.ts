/**
 * @file src/main/settings-manager.ts
 * @purpose App settings: load / deep-merge partial update / validate /
 *   persist / broadcast. Pattern ported from Marina's SettingsManager,
 *   trimmed to Iris's M0 schema (theme + fonts).
 *
 * Storage location: ~/.iris/settings.json — Iris's machine-level namespace.
 * NOT Electron userData.
 *
 * Settings apply immediately on update (no save button); the manager emits
 * 'settingsChanged' with dotted-path changedKeys for renderer broadcast.
 */
import { EventEmitter } from 'node:events';
import { isAbsolute, normalize, resolve } from 'node:path';
import {
  AGENT_PRESETS,
  type AgentConfig,
  type DeepPartial,
  type LocalePreference,
  RUNNING_SESSION_KINDS,
  type Settings,
  type ThemeId,
} from '@shared/types';
import { DARK_THEMES, DEFAULT_THEME, LIGHT_THEMES } from '@shared/theme-catalog';
import { JsonStore } from './persistence';
export { appDataDir, irisHomeDir, settingsFilePath } from './platform/paths';

/**
 * Directory of Iris's machine-level namespace. Always the real ~/.iris so
 * generated hook scripts remain stable across dev and packaged builds.
 */

/**
 * Directory App-owned persistence lives in. Dev builds fork to ~/.iris-dev
 * so `npm run dev` and a packaged exe on the same machine never trample each
 * other's settings.json (Marina DEV-COEXIST lesson — there it was solved via
 * per-productName userData; Iris's path is homedir-derived, so the fork is
 * explicit here). Portable and installed share ~/.iris: same machine, same
 * machine-level settings.
 */

export const MAX_RECENT_ROOTS = 10;

/** The UI font default before themes owned fonts (issue 2026-12-02-对主题效果的
 *  进一步处理). A stored value equal to it was never chosen by the user, so it
 *  is migrated to '' (follow the theme) on load. */
const LEGACY_DEFAULT_UI_FONT = "'LXGW WenKai', system-ui, sans-serif";

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  locale: 'system',
  appearance: {
    theme: DEFAULT_THEME,
    paneStyle: 'layered',
    titleBarStyle: 'system',
    // Empty = follow the theme's font (--theme-font-ui in global.css).
    uiFontFamily: '',
    terminalFontFamily:
      "'Cascadia Mono', 'JetBrains Mono', 'Consolas', 'LXGW WenKai Mono', monospace",
    terminalFontSize: 13,
    terminalLineHeight: 1.2,
    uiZoom: 1.0,
    leftPane: {
      headerLayout: 'compact',
      showNewWorkspace: true,
      runningSessions: {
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
      },
    },
  },
  behavior: {
    restoreProjectsOnStartup: false,
    selectOnCopy: true,
    terminalRightClick: 'menu',
    terminalDocDrop: 'content',
    autoCheckTodosOnDone: false,
    confirmOnQuit: true,
    autoCheckUpdates: true,
    editorBlockEdit: false,
    editorBodyAlign: 'center',
    editorMaxWidth: 58,
    editorAutosave: true,
    editorAutosaveDelayMs: 1500,
    editorSaveOnBlur: true,
    editorConflictPolicy: 'ask',
    htmlPreviewScripts: true,
    htmlPreviewNetwork: false,
  },
  project: {
    lastRoot: null,
    openRoots: [],
    recentRoots: [],
  },
  experimental: {
    irisAgent: false,
    irisAgentDefaultModel: null,
    jtpTools: {
      read: true, edit: true, write: true, terminal: true,
      task_start: true, task_get: true, task_list: true, task_cancel: true,
    },
    mcpServers: [],
  },
  agents: AGENT_PRESETS.filter((preset) =>
    ['claude', 'codex', 'antigravity', 'deepseek-harness', 'shell'].includes(preset.id),
  ).map((preset) => ({ ...preset })),
  notifications: {
    enabled: true,
    onAttention: true,
    onError: true,
    onDone: true,
    doneMinSeconds: 30,
    flashTaskbar: true,
    sound: true,
  },
  advanced: {
    activeIdleThresholdSeconds: 2,
    terminalRenderer: 'auto',
  },
};

const VALID_THEMES: readonly ThemeId[] = [...LIGHT_THEMES, ...DARK_THEMES];

const VALID_LOCALES: LocalePreference[] = ['system', 'zh-CN', 'en-US'];

export class SettingsError extends Error {
  constructor(
    public readonly code: 'InvalidSettings' | 'IncompatibleVersion',
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(`[SettingsManager] ${code}: ${message}`);
    this.name = 'SettingsError';
  }
}

export class SettingsManager extends EventEmitter {
  private settings: Settings = DEFAULT_SETTINGS;
  private legacyTrustRoots: string[] = [];

  constructor(private readonly store: JsonStore<Settings>) {
    super();
  }

  /** Call once at startup. Loads from store, deep-merging over defaults so
   *  files written by older versions gain new fields automatically. */
  async initialize(): Promise<'main' | 'bak' | 'default'> {
    const result = await this.store.load(DEFAULT_SETTINGS);
    const loaded = deepMerge(DEFAULT_SETTINGS, result.value as DeepPartial<Settings>);
    const hadLegacyAgentFields =
      Array.isArray(loaded.agents) &&
      loaded.agents.some(
        (agent) =>
          agent &&
          typeof agent === 'object' &&
          ('injection' in agent || 'onExit' in agent),
      );
    // Whole-project command trust moved to the per-command authorization
    // store. The old records are dropped, never converted; their roots are
    // handed over once so the next confirmation can explain the change.
    const legacyTrust = dropLegacyCommandTrust(loaded);
    this.legacyTrustRoots = legacyTrust ?? [];
    const merged = normalizeAgentSettings(loaded);
    // Only migrate the untouched built-in Gemini launcher on load. Keep its
    // stable id for session references, and leave user-edited launchers alone.
    let migratedGemini = false;
    if (Array.isArray(merged.agents)) {
      merged.agents = merged.agents.map((agent) => {
        if (agent?.id !== 'gemini' || agent.label !== 'gemini' || agent.command !== 'gemini') {
          return agent;
        }
        migratedGemini = true;
        return { ...agent, label: 'Antigravity', command: 'agy' };
      });
    }
    // The shared Codex server does not inherit each terminal's Iris context.
    // Upgrade only the untouched preset; custom commands remain user-owned.
    let migratedCodex = false;
    if (Array.isArray(merged.agents)) {
      merged.agents = merged.agents.map((agent) => {
        if (agent?.id !== 'codex' || agent.label !== 'codex' || agent.command !== 'codex') {
          return agent;
        }
        migratedCodex = true;
        return { ...agent, command: 'codex --no-daemon' };
      });
    }
    // Files written before the status protocol existed have no choice stored.
    // Default the two CLIs known to speak OSC 7501 to it; everything else
    // keeps the output heuristic (the safe default for an unknown command).
    let migratedStatusProtocol = false;
    if (Array.isArray(merged.agents)) {
      merged.agents = merged.agents.map((agent) => {
        if (!agent || typeof agent !== 'object' || agent.statusProtocol !== undefined) return agent;
        migratedStatusProtocol = true;
        return {
          ...agent,
          statusProtocol: agent.id === 'claude' || agent.id === 'codex' ? 'osc7501' : 'activity',
        };
      });
    }
    // Removed or unrecognized themes always fall back to the current default.
    const unknownTheme = !VALID_THEMES.includes(merged.appearance.theme);
    if (unknownTheme) merged.appearance.theme = DEFAULT_THEME;
    const legacyUiFont = merged.appearance.uiFontFamily.trim() === LEGACY_DEFAULT_UI_FONT;
    if (legacyUiFont) merged.appearance.uiFontFamily = '';
    if (merged.version !== 1) {
      throw new SettingsError(
        'IncompatibleVersion',
        `settings version=${merged.version} not supported (expected 1); ` +
          `delete ~/.iris/settings.json and restart if downgrading`,
      );
    }
    validateSettings(merged);
    this.settings = merged;
    if (
      (hadLegacyAgentFields || legacyTrust !== null || migratedGemini || migratedCodex || migratedStatusProtocol || unknownTheme || legacyUiFont) &&
      result.source === 'main'
    ) {
      this.store.set(structuredClone(merged));
    }
    return result.source;
  }

  /** Deep copy of current settings. */
  get(): Settings {
    return structuredClone(this.settings);
  }

  /**
   * Partial update: deep-merge → validate → commit + persist + emit.
   * @throws SettingsError on validation failure (state unchanged).
   */
  update(partial: DeepPartial<Settings>): void {
    if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
      throw new SettingsError(
        'InvalidSettings',
        `partial must be an object, got: ${typeof partial}${Array.isArray(partial) ? ' (Array)' : ''}`,
      );
    }
    const next = normalizeAgentSettings(deepMerge(this.settings, partial));
    // The generic settings channel must not be able to bring trust back.
    dropLegacyCommandTrust(next);
    if (!VALID_THEMES.includes(next.appearance.theme)) next.appearance.theme = DEFAULT_THEME;
    validateSettings(next);

    const changedKeys = diffKeys('', this.settings, next);
    if (changedKeys.length === 0) return;

    this.settings = next;
    this.store.set(structuredClone(next));
    this.emit('settingsChanged', { settings: structuredClone(next), changedKeys });
  }

  /** Record a successfully opened project in most-recent-first order. */
  recordRecentProject(root: string): void {
    this.update({
      project: { recentRoots: addRecentRoot(this.settings.project.recentRoots, root) },
    });
  }

  /** Forget one recent project without affecting open-window restoration. */
  removeRecentProject(root: string): void {
    this.update({
      project: { recentRoots: removeRecentRoot(this.settings.project.recentRoots, root) },
    });
  }

  /** Project roots that held whole-project command trust in a file written by an older Iris. */
  legacyCommandTrustRoots(): string[] {
    return [...this.legacyTrustRoots];
  }

  /** Wait for pending writes (call before quit). */
  async flush(): Promise<void> {
    await this.store.flush();
  }
}

// ──────────────────────────────────────────────────────────────────
// Utilities (exported for unit tests)
// ──────────────────────────────────────────────────────────────────

/** Remove the retired `project.commandTrust` map in place; returns its roots, or null if absent. */
export function dropLegacyCommandTrust(settings: Settings): string[] | null {
  const project = settings.project as Settings['project'] & { commandTrust?: unknown };
  if (!project || typeof project !== 'object' || !('commandTrust' in project)) return null;
  const legacy = project.commandTrust;
  delete project.commandTrust;
  return legacy && typeof legacy === 'object' && !Array.isArray(legacy)
    ? Object.keys(legacy).filter(root => isAbsolute(root))
    : [];
}

/** Deep-merge objects; arrays are replaced wholesale; undefined never overwrites. */
export function deepMerge<T>(target: T, partial: DeepPartial<T> | undefined): T {
  if (partial === undefined || partial === null) return target;
  if (typeof target !== 'object' || target === null) {
    return partial as unknown as T;
  }
  if (Array.isArray(target)) {
    return (Array.isArray(partial) ? partial : target) as T;
  }
  const result: Record<string, unknown> = { ...(target as Record<string, unknown>) };
  for (const key of Object.keys(partial as object)) {
    const partialValue = (partial as Record<string, unknown>)[key];
    if (partialValue === undefined) continue;
    const targetValue = (target as Record<string, unknown>)[key];
    if (
      typeof targetValue === 'object' &&
      targetValue !== null &&
      !Array.isArray(targetValue) &&
      typeof partialValue === 'object' &&
      partialValue !== null &&
      !Array.isArray(partialValue)
    ) {
      result[key] = deepMerge(targetValue, partialValue as DeepPartial<unknown>);
    } else {
      result[key] = partialValue;
    }
  }
  return result as T;
}

/**
 * Strip legacy/inert launcher properties while preserving the stable fields
 * and array order. Invalid values are left structurally invalid so the normal
 * settings validator can report them instead of silently repairing data.
 */
export function normalizeAgentSettings(settings: Settings): Settings {
  if (!Array.isArray(settings.agents)) return settings;
  const agents = settings.agents.map((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return value as AgentConfig;
    }
    const source = value as AgentConfig;
    const launcher: AgentConfig = {
      id: source.id,
      label: source.label,
      command: source.command,
    };
    if (source.statusProtocol !== undefined) launcher.statusProtocol = source.statusProtocol;
    return launcher;
  });
  return { ...settings, agents };
}

/** Normalize for storage while preserving the filesystem's display casing. */
function normalizeRecentRoot(root: string): string {
  return normalize(resolve(root));
}

/** Windows paths are case-insensitive; other platforms keep native semantics. */
function recentRootKey(root: string): string {
  const normalized = normalizeRecentRoot(root);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function addRecentRoot(current: readonly string[], root: string): string[] {
  const normalized = normalizeRecentRoot(root);
  const key = recentRootKey(normalized);
  const rest = current
    .map(normalizeRecentRoot)
    .filter((item) => recentRootKey(item) !== key);
  return [normalized, ...rest].slice(0, MAX_RECENT_ROOTS);
}

export function removeRecentRoot(current: readonly string[], root: string): string[] {
  const key = recentRootKey(root);
  return current
    .map(normalizeRecentRoot)
    .filter((item) => recentRootKey(item) !== key)
    .slice(0, MAX_RECENT_ROOTS);
}

/** Startup projection: welcome page by default, optional multi-window restore. */
export function projectRootsForStartup(settings: Settings): string[] {
  if (!settings.behavior.restoreProjectsOnStartup) return [];
  if (settings.project.openRoots.length > 0) return [...settings.project.openRoots];
  return settings.project.lastRoot ? [settings.project.lastRoot] : [];
}

/** Field-level diff as dotted paths ("appearance.theme"). */
export function diffKeys<T>(prefix: string, a: T, b: T): string[] {
  if (a === b) return [];
  if (
    typeof a !== 'object' ||
    a === null ||
    typeof b !== 'object' ||
    b === null ||
    Array.isArray(a) ||
    Array.isArray(b)
  ) {
    return JSON.stringify(a) === JSON.stringify(b) ? [] : [prefix || '*'];
  }
  const keys = new Set([
    ...Object.keys(a as Record<string, unknown>),
    ...Object.keys(b as Record<string, unknown>),
  ]);
  const result: string[] = [];
  for (const key of keys) {
    const subPrefix = prefix ? `${prefix}.${key}` : key;
    const aVal = (a as Record<string, unknown>)[key];
    const bVal = (b as Record<string, unknown>)[key];
    result.push(...diffKeys(subPrefix, aVal, bVal));
  }
  return result;
}

/** @throws SettingsError on any out-of-range / invalid-enum field. */
export function validateSettings(s: Settings): void {
  if (!['system', 'macos', 'windows'].includes(s.appearance.titleBarStyle)) {
    throw new SettingsError('InvalidSettings', 'appearance.titleBarStyle must be system, macos or windows');
  }
  if (!VALID_LOCALES.includes(s.locale)) {
    throw new SettingsError(
      'InvalidSettings',
      `locale="${s.locale}" invalid, allowed: ${VALID_LOCALES.join(', ')}`,
      { field: 'locale', got: s.locale, allowed: VALID_LOCALES },
    );
  }
  if (!VALID_THEMES.includes(s.appearance.theme)) {
    throw new SettingsError(
      'InvalidSettings',
      `appearance.theme="${s.appearance.theme}" invalid, allowed: ${VALID_THEMES.join(', ')}`,
      { field: 'appearance.theme', got: s.appearance.theme, allowed: VALID_THEMES },
    );
  }
  if (!['cards', 'layered', 'columns', 'floating'].includes(s.appearance.paneStyle)) {
    throw new SettingsError(
      'InvalidSettings',
      `appearance.paneStyle="${s.appearance.paneStyle}" must be cards, layered, columns or floating`,
      {
        field: 'appearance.paneStyle',
        got: s.appearance.paneStyle,
        allowed: ['cards', 'layered', 'columns', 'floating'],
      },
    );
  }
  const size = s.appearance.terminalFontSize;
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 8 || size > 24) {
    throw new SettingsError(
      'InvalidSettings',
      `appearance.terminalFontSize=${size} out of range [8, 24]`,
    );
  }
  const lineHeight = s.appearance.terminalLineHeight;
  if (
    typeof lineHeight !== 'number' ||
    !Number.isFinite(lineHeight) ||
    lineHeight < 1.0 ||
    lineHeight > 2.0
  ) {
    throw new SettingsError(
      'InvalidSettings',
      `appearance.terminalLineHeight=${lineHeight} out of range [1.0, 2.0]`,
    );
  }
  const zoom = s.appearance.uiZoom;
  if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom < 0.75 || zoom > 1.5) {
    throw new SettingsError(
      'InvalidSettings',
      `appearance.uiZoom=${zoom} out of range [0.75, 1.5]`,
    );
  }
  const leftPane = s.appearance.leftPane;
  if (!leftPane || typeof leftPane !== 'object') {
    throw new SettingsError('InvalidSettings', 'appearance.leftPane must be an object');
  }
  if (!['compact', 'views'].includes(leftPane.headerLayout)) {
    throw new SettingsError(
      'InvalidSettings',
      `appearance.leftPane.headerLayout="${leftPane.headerLayout}" must be compact or views`,
    );
  }
  if (typeof leftPane.showNewWorkspace !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'appearance.leftPane.showNewWorkspace must be a boolean');
  }
  const running = leftPane.runningSessions;
  if (!running || typeof running !== 'object') {
    throw new SettingsError('InvalidSettings', 'appearance.leftPane.runningSessions must be an object');
  }
  if (typeof running.enabled !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'appearance.leftPane.runningSessions.enabled must be a boolean');
  }
  const include = running.include;
  if (!include || typeof include !== 'object' || Array.isArray(include)) {
    throw new SettingsError('InvalidSettings', 'appearance.leftPane.runningSessions.include must be an object');
  }
  for (const kind of RUNNING_SESSION_KINDS) {
    if (typeof include[kind] !== 'boolean') {
      throw new SettingsError(
        'InvalidSettings',
        `appearance.leftPane.runningSessions.include.${kind} must be a boolean`,
      );
    }
  }
  if (!['hidden', 'all'].includes(running.show)) {
    throw new SettingsError(
      'InvalidSettings',
      `appearance.leftPane.runningSessions.show="${running.show}" must be hidden or all`,
    );
  }
  if (!Number.isInteger(running.maxRows) || running.maxRows < 1 || running.maxRows > 20) {
    throw new SettingsError(
      'InvalidSettings',
      `appearance.leftPane.runningSessions.maxRows=${running.maxRows} out of range [1, 20]`,
    );
  }
  if (typeof s.behavior.restoreProjectsOnStartup !== 'boolean') {
    throw new SettingsError(
      'InvalidSettings',
      'behavior.restoreProjectsOnStartup must be a boolean',
    );
  }
  if (typeof s.behavior.selectOnCopy !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.selectOnCopy must be a boolean');
  }
  if (!['menu', 'paste'].includes(s.behavior.terminalRightClick)) {
    throw new SettingsError(
      'InvalidSettings',
      `behavior.terminalRightClick="${s.behavior.terminalRightClick}" must be menu or paste`,
    );
  }
  if (!['path', 'content'].includes(s.behavior.terminalDocDrop)) {
    throw new SettingsError(
      'InvalidSettings',
      `behavior.terminalDocDrop="${s.behavior.terminalDocDrop}" must be path or content`,
    );
  }
  if (typeof s.behavior.autoCheckTodosOnDone !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.autoCheckTodosOnDone must be a boolean');
  }
  if (typeof s.behavior.confirmOnQuit !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.confirmOnQuit must be a boolean');
  }
  if (typeof s.behavior.autoCheckUpdates !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.autoCheckUpdates must be a boolean');
  }
  if (typeof s.behavior.editorBlockEdit !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.editorBlockEdit must be a boolean');
  }
  if (!['center', 'left'].includes(s.behavior.editorBodyAlign)) {
    throw new SettingsError(
      'InvalidSettings',
      `behavior.editorBodyAlign="${s.behavior.editorBodyAlign}" must be center or left`,
    );
  }
  if (
    typeof s.behavior.editorMaxWidth !== 'number' ||
    !Number.isFinite(s.behavior.editorMaxWidth) ||
    s.behavior.editorMaxWidth < 30 ||
    s.behavior.editorMaxWidth > 120
  ) {
    throw new SettingsError(
      'InvalidSettings',
      `behavior.editorMaxWidth=${s.behavior.editorMaxWidth} must be a number in [30, 120]`,
    );
  }
  if (typeof s.behavior.editorAutosave !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.editorAutosave must be a boolean');
  }
  if (
    typeof s.behavior.editorAutosaveDelayMs !== 'number' ||
    !Number.isFinite(s.behavior.editorAutosaveDelayMs) ||
    s.behavior.editorAutosaveDelayMs < 300 ||
    s.behavior.editorAutosaveDelayMs > 10000
  ) {
    throw new SettingsError(
      'InvalidSettings',
      `behavior.editorAutosaveDelayMs=${s.behavior.editorAutosaveDelayMs} must be a number in [300, 10000]`,
    );
  }
  if (typeof s.behavior.editorSaveOnBlur !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.editorSaveOnBlur must be a boolean');
  }
  if (!['ask', 'overwrite'].includes(s.behavior.editorConflictPolicy)) {
    throw new SettingsError(
      'InvalidSettings',
      `behavior.editorConflictPolicy="${s.behavior.editorConflictPolicy}" must be ask or overwrite`,
    );
  }
  if (typeof s.behavior.htmlPreviewScripts !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.htmlPreviewScripts must be a boolean');
  }
  if (typeof s.behavior.htmlPreviewNetwork !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'behavior.htmlPreviewNetwork must be a boolean');
  }
  // '' is valid: it means "follow the theme's font".
  if (typeof s.appearance.uiFontFamily !== 'string') {
    throw new SettingsError('InvalidSettings', 'appearance.uiFontFamily must be a string');
  }
  if (
    typeof s.appearance.terminalFontFamily !== 'string' ||
    !s.appearance.terminalFontFamily.trim()
  ) {
    throw new SettingsError(
      'InvalidSettings',
      'appearance.terminalFontFamily must be a non-empty string',
    );
  }
  if (s.project.lastRoot !== null && typeof s.project.lastRoot !== 'string') {
    throw new SettingsError('InvalidSettings', 'project.lastRoot must be a string or null');
  }
  if (!Array.isArray(s.project.openRoots) || s.project.openRoots.some((r) => typeof r !== 'string')) {
    throw new SettingsError('InvalidSettings', 'project.openRoots must be a string[]');
  }
  if (
    !Array.isArray(s.project.recentRoots) ||
    s.project.recentRoots.length > MAX_RECENT_ROOTS ||
    s.project.recentRoots.some((r) => typeof r !== 'string' || !isAbsolute(r))
  ) {
    throw new SettingsError(
      'InvalidSettings',
      `project.recentRoots must be an absolute string[] with at most ${MAX_RECENT_ROOTS} entries`,
    );
  }
  if ('commandTrust' in s.project) {
    throw new SettingsError(
      'InvalidSettings',
      'project.commandTrust is no longer stored in settings; command authorizations are per command',
    );
  }
  if (typeof s.experimental.irisAgent !== 'boolean') {
    throw new SettingsError('InvalidSettings', 'experimental.irisAgent must be a boolean');
  }
  if (
    !s.experimental.jtpTools ||
    typeof s.experimental.jtpTools !== 'object' ||
    Array.isArray(s.experimental.jtpTools) ||
    Object.entries(s.experimental.jtpTools).some(([id, value]) =>
      (!['read', 'edit', 'write', 'terminal', 'task_start', 'task_get', 'task_list', 'task_cancel'].includes(id) && !id.startsWith('mcp.')) ||
      typeof value !== 'boolean',
    )
  ) {
    throw new SettingsError('InvalidSettings', 'experimental.jtpTools must map known JTP tool IDs to booleans');
  }
  if (!Array.isArray(s.experimental.mcpServers) || s.experimental.mcpServers.some((server) =>
    !server || typeof server.id !== 'string' || !server.id || typeof server.command !== 'string' || !server.command ||
    (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((arg) => typeof arg !== 'string'))),
  )) {
    throw new SettingsError('InvalidSettings', 'experimental.mcpServers must contain valid stdio server configurations');
  }
  const defaultModel = s.experimental.irisAgentDefaultModel;
  if (
    defaultModel !== null &&
    (!defaultModel ||
      typeof defaultModel !== 'object' ||
      Array.isArray(defaultModel) ||
      typeof defaultModel.provider !== 'string' ||
      !defaultModel.provider ||
      typeof defaultModel.modelId !== 'string' ||
      !defaultModel.modelId)
  ) {
    throw new SettingsError(
      'InvalidSettings',
      'experimental.irisAgentDefaultModel must be null or { provider, modelId }',
    );
  }
  if (!Array.isArray(s.agents) || s.agents.length === 0) {
    throw new SettingsError('InvalidSettings', 'agents must be a non-empty array');
  }
  for (const a of s.agents) {
    if (!a || typeof a.id !== 'string' || !a.id || typeof a.label !== 'string' || !a.label) {
      throw new SettingsError('InvalidSettings', 'each agent needs non-empty id and label');
    }
    if (typeof a.command !== 'string') {
      throw new SettingsError('InvalidSettings', `agent "${a.id}" command must be a string`);
    }
    if (
      a.statusProtocol !== undefined &&
      a.statusProtocol !== 'osc7501' &&
      a.statusProtocol !== 'activity'
    ) {
      throw new SettingsError(
        'InvalidSettings',
        `agent "${a.id}" statusProtocol must be osc7501 or activity`,
      );
    }
  }
  const ids = new Set<string>();
  for (const a of s.agents) {
    if (ids.has(a.id)) {
      throw new SettingsError('InvalidSettings', `duplicate agent id "${a.id}"`);
    }
    ids.add(a.id);
  }
  const notifications = s.notifications;
  if (!notifications || typeof notifications !== 'object' || Array.isArray(notifications)) {
    throw new SettingsError('InvalidSettings', 'notifications must be an object');
  }
  for (const key of ['enabled', 'onAttention', 'onError', 'onDone', 'flashTaskbar', 'sound'] as const) {
    if (typeof notifications[key] !== 'boolean') {
      throw new SettingsError('InvalidSettings', `notifications.${key} must be a boolean`);
    }
  }
  const doneMin = notifications.doneMinSeconds;
  if (typeof doneMin !== 'number' || !Number.isFinite(doneMin) || doneMin < 0 || doneMin > 3600) {
    throw new SettingsError(
      'InvalidSettings',
      `notifications.doneMinSeconds=${doneMin} out of range [0, 3600]`,
    );
  }
  const threshold = s.advanced.activeIdleThresholdSeconds;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0.1 || threshold > 60) {
    throw new SettingsError(
      'InvalidSettings',
      `advanced.activeIdleThresholdSeconds=${threshold} out of range [0.1, 60]`,
    );
  }
  if (!['auto', 'webgl', 'dom'].includes(s.advanced.terminalRenderer)) {
    throw new SettingsError(
      'InvalidSettings',
      `advanced.terminalRenderer="${s.advanced.terminalRenderer}" must be auto / webgl / dom`,
    );
  }
}
