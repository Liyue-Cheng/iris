import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { LUCIDE_ICON_NAMES } from '@shared/lucide-icon-names';
import type {
  ProjectSettings,
  ProjectSettingsSnapshot,
  ProjectToolbarAction,
} from '@shared/types';
import { FOREIGN_AGENT_ENTRIES } from './iris-templates';
import { withStructureLock } from './structure-lock';
import { writeFileAtomic } from './atomic-write';
import { LAYOUT_VERSION, PROJECT_SETTINGS_PATH } from '@shared/layout';

export const PROJECT_SETTINGS_RELATIVE_PATH = PROJECT_SETTINGS_PATH;
/** Schema version of `.iris/settings.json` this build reads and writes. */
export const PROJECT_SETTINGS_VERSION = 1;
export const MISSING_PROJECT_SETTINGS_REVISION = 'missing';
export const MAX_PROJECT_TOOLBAR_ACTIONS = 32;
export const MAX_PROJECT_ICON_LENGTH = 80;
export const MAX_PROJECT_DESCRIPTION_LENGTH = 160;
export const MAX_PROJECT_COMMAND_LENGTH = 4096;
export const MAX_PROJECT_SETTINGS_BYTES = 1024 * 1024;
export const SUPPORTED_PROJECT_ENTRY_PATHS: readonly string[] = [
  'AGENTS.md',
  ...FOREIGN_AGENT_ENTRIES,
];

const lucideIconNames = new Set<string>(LUCIDE_ICON_NAMES);

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  version: 1,
  prompts: { project: '' },
  agentContext: { entries: ['AGENTS.md'] },
  toolbar: { actions: [] },
};

export class ProjectSettingsError extends Error {
  constructor(
    public readonly code: 'InvalidSettings' | 'WriteConflict' | 'ReadFailed' | 'WriteFailed',
    message: string,
  ) {
    super(`[ProjectSettings] ${code}: ${message}`);
    this.name = 'ProjectSettingsError';
  }
}

interface FileRead {
  text: string | null;
  revision: string;
  error: string | null;
}

function settingsPath(root: string): string {
  return join(root, PROJECT_SETTINGS_RELATIVE_PATH);
}

function revisionFor(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function readFile(root: string): Promise<FileRead> {
  try {
    const path = settingsPath(root);
    const stat = await fs.stat(path);
    if (stat.size > MAX_PROJECT_SETTINGS_BYTES) {
      return {
        text: null,
        revision: MISSING_PROJECT_SETTINGS_REVISION,
        error: `Project settings exceeds the ${MAX_PROJECT_SETTINGS_BYTES}-byte limit`,
      };
    }
    const text = await fs.readFile(path, 'utf8');
    if (Buffer.byteLength(text, 'utf8') > MAX_PROJECT_SETTINGS_BYTES) {
      return {
        text: null,
        revision: MISSING_PROJECT_SETTINGS_REVISION,
        error: `Project settings exceeds the ${MAX_PROJECT_SETTINGS_BYTES}-byte limit`,
      };
    }
    return { text, revision: revisionFor(text), error: null };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { text: null, revision: MISSING_PROJECT_SETTINGS_REVISION, error: null };
    }
    return {
      text: null,
      revision: MISSING_PROJECT_SETTINGS_REVISION,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function duplicateIds(actions: readonly unknown[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const entry of actions) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    if (seen.has(entry.id)) duplicates.add(entry.id);
    seen.add(entry.id);
  }
  return duplicates;
}

function normalizeAction(value: unknown, index: number, duplicates: Set<string>, newId: () => string): {
  action: ProjectToolbarAction | null;
  diagnostic: string | null;
} {
  if (!isRecord(value)) {
    return { action: null, diagnostic: `toolbar.actions[${index}] must be an object` };
  }
  const icon = typeof value.icon === 'string' ? value.icon.trim() : '';
  const description = typeof value.description === 'string' ? value.description.trim() : '';
  // Validate blank input without changing the text displayed, hashed and executed.
  const command = typeof value.command === 'string' ? value.command : '';
  const terminal = value.terminal;
  if (
    !icon ||
    icon.length > MAX_PROJECT_ICON_LENGTH ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(icon) ||
    !lucideIconNames.has(icon)
  ) {
    return {
      action: null,
      diagnostic: `toolbar.actions[${index}].icon must name an available Lucide icon`,
    };
  }
  if (!description || description.length > MAX_PROJECT_DESCRIPTION_LENGTH) {
    return {
      action: null,
      diagnostic: `toolbar.actions[${index}].description must be 1-${MAX_PROJECT_DESCRIPTION_LENGTH} characters`,
    };
  }
  if (!command.trim() || command.length > MAX_PROJECT_COMMAND_LENGTH) {
    return {
      action: null,
      diagnostic: `toolbar.actions[${index}].command must be 1-${MAX_PROJECT_COMMAND_LENGTH} characters`,
    };
  }
  if (terminal !== 'iris' && terminal !== 'system') {
    return {
      action: null,
      diagnostic: `toolbar.actions[${index}].terminal must be iris or system`,
    };
  }
  const { onRepeat } = value;
  if (onRepeat !== undefined && onRepeat !== 'new' && onRepeat !== 'restart') {
    return { action: null, diagnostic: `toolbar.actions[${index}].onRepeat must be new or restart` };
  }
  if (onRepeat === 'restart' && terminal !== 'iris') {
    return { action: null, diagnostic: `toolbar.actions[${index}].onRepeat restart requires an Iris terminal` };
  }
  // No duplicate can safely inherit a running command's restart identity.
  const id = typeof value.id === 'string' && /^[a-z0-9-]{1,64}$/.test(value.id) && !duplicates.has(value.id)
    ? value.id : newId();
  // Keep extension fields when the settings panel edits or reorders existing entries.
  const action: ProjectToolbarAction = { ...value, id, icon, description, command, terminal };
  if (terminal === 'system') delete action.onRepeat;
  return { action, diagnostic: null };
}

function parseSettings(text: string, newId: (index: number) => string = () => randomUUID()): {
  repaired?: boolean;
  settings: ProjectSettings;
  diagnostics: string[];
  error: string | null;
  raw: Record<string, unknown> | null;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      raw: null,
    };
  }
  if (!isRecord(parsed)) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: 'The project settings root must be an object',
      raw: null,
    };
  }
  if (parsed.version !== PROJECT_SETTINGS_VERSION) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error:
        typeof parsed.version === 'number' && parsed.version > PROJECT_SETTINGS_VERSION
          ? `Project settings version ${parsed.version} was written by a newer Iris (this build supports ${PROJECT_SETTINGS_VERSION}); upgrade Iris`
          : `Unsupported project settings version: ${String(parsed.version)}`,
      raw: parsed,
    };
  }
  const prompts = parsed.prompts;
  if (prompts !== undefined && !isRecord(prompts)) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: 'prompts must be an object',
      raw: parsed,
    };
  }
  const projectPrompt = isRecord(prompts) ? prompts.project : undefined;
  if (projectPrompt !== undefined && typeof projectPrompt !== 'string') {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: 'prompts.project must be a string',
      raw: parsed,
    };
  }
  const agentContext = parsed.agentContext;
  if (agentContext !== undefined && !isRecord(agentContext)) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: 'agentContext must be an object',
      raw: parsed,
    };
  }
  const rawEntries = isRecord(agentContext) ? agentContext.entries : undefined;
  if (
    rawEntries !== undefined &&
    (!Array.isArray(rawEntries) || rawEntries.some((entry) => typeof entry !== 'string'))
  ) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: 'agentContext.entries must be a string[]',
      raw: parsed,
    };
  }
  const entries = rawEntries === undefined ? ['AGENTS.md'] : [...new Set(rawEntries)];
  if (!entries.includes('AGENTS.md')) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: 'agentContext.entries must include AGENTS.md',
      raw: parsed,
    };
  }
  const unsupportedEntry = entries.find(
    (entry) => !SUPPORTED_PROJECT_ENTRY_PATHS.includes(entry),
  );
  if (unsupportedEntry) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: `Unsupported agent context entry: ${unsupportedEntry}`,
      raw: parsed,
    };
  }
  const toolbar = parsed.toolbar;
  if (toolbar !== undefined && !isRecord(toolbar)) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: 'toolbar must be an object',
      raw: parsed,
    };
  }
  const rawActions = isRecord(toolbar) ? toolbar.actions : undefined;
  if (rawActions !== undefined && !Array.isArray(rawActions)) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      diagnostics: [],
      error: 'toolbar.actions must be an array',
      raw: parsed,
    };
  }
  const diagnostics: string[] = [];
  const actions: ProjectToolbarAction[] = [];
  let repaired = false;
  const duplicates = duplicateIds(rawActions ?? []);
  for (const [index, value] of (rawActions ?? []).entries()) {
    if (index >= MAX_PROJECT_TOOLBAR_ACTIONS) {
      diagnostics.push(`toolbar.actions is limited to ${MAX_PROJECT_TOOLBAR_ACTIONS} entries`);
      break;
    }
    const normalized = normalizeAction(value, index, duplicates, () => newId(index));
    if (normalized.action && isRecord(value)) {
      actions.push(normalized.action);
      if (value.id !== normalized.action.id) {
        value.id = normalized.action.id;
        repaired = true;
      }
    }
    if (normalized.diagnostic) diagnostics.push(normalized.diagnostic);
  }
  return {
    settings: {
      version: 1,
      prompts: { project: projectPrompt ?? '' },
      agentContext: { entries },
      toolbar: { actions },
    },
    diagnostics,
    error: null,
    raw: parsed,
    repaired,
  };
}

export type ProjectSettingsFileSnapshot = Omit<ProjectSettingsSnapshot, 'commandTrust' | 'trustAvailable'> & {
  entryListExplicit: boolean;
};

export function readProjectSettings(root: string): Promise<ProjectSettingsFileSnapshot> {
  // Separate file key: callers may already hold the project tree lock.
  return withStructureLock(settingsPath(root), () => readSettingsLocked(root));
}

async function readSettingsLocked(root: string, retry = true): Promise<ProjectSettingsFileSnapshot> {
  const file = await readFile(root);
  if (file.error) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      revision: file.revision,
      exists: false,
      diagnostics: [],
      error: file.error,
      entryListExplicit: false,
    };
  }
  if (file.text === null) {
    return {
      settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
      revision: MISSING_PROJECT_SETTINGS_REVISION,
      exists: false,
      diagnostics: [],
      error: null,
      entryListExplicit: false,
    };
  }
  let parsed = parseSettings(file.text);
  if (parsed.repaired && parsed.raw) {
    const target = settingsPath(root);
    const text = JSON.stringify(parsed.raw, null, 2) + '\n';
    try {
      const stat = await fs.lstat(target);
      if (!stat.isFile() || !(stat.mode & 0o222) ||
          Buffer.byteLength(text) > MAX_PROJECT_SETTINGS_BYTES ||
          (typeof parsed.raw.layoutVersion === 'number' && parsed.raw.layoutVersion > LAYOUT_VERSION)) {
        throw new Error('Cannot safely update project settings');
      }
      await replaceSettings(root, text, file.revision);
      file.revision = revisionFor(text);
    } catch (err) {
      if (err instanceof ProjectSettingsError && err.code === 'WriteConflict') {
        if (retry) return readSettingsLocked(root, false);
        throw err;
      }
      // Repeated IPC checks must see the same temporary IDs on read-only projects.
      parsed = parseSettings(file.text, index => 'temp-' + revisionFor(file.revision + '-' + index).slice(0, 32));
      parsed.diagnostics.push('Toolbar IDs are temporary. Iris could not save them to .iris/settings.json.');
    }
  }
  return {
    settings: parsed.settings,
    revision: file.revision,
    exists: true,
    diagnostics: parsed.diagnostics,
    error: parsed.error,
    entryListExplicit:
      !!parsed.raw &&
      isRecord(parsed.raw.agentContext) &&
      Array.isArray(parsed.raw.agentContext.entries),
  };
}

export async function updateProjectToolbar(
  root: string,
  actions: readonly ProjectToolbarAction[],
  expectedRevision: string,
): Promise<ProjectSettingsFileSnapshot> {
  if (!Array.isArray(actions) || actions.length > MAX_PROJECT_TOOLBAR_ACTIONS) {
    throw new ProjectSettingsError(
      'InvalidSettings',
      `toolbar.actions must contain at most ${MAX_PROJECT_TOOLBAR_ACTIONS} entries`,
    );
  }
  const duplicates = duplicateIds(actions);
  const normalizedActions = actions.map((action, index) => {
    const normalized = normalizeAction(action, index, duplicates, randomUUID);
    if (!normalized.action) {
      throw new ProjectSettingsError('InvalidSettings', normalized.diagnostic ?? 'Invalid action');
    }
    return normalized.action;
  });

  return updateProjectSettings(root, expectedRevision, (raw, diagnostics) => {
    // The renderer only sees valid entries. Reject a lossy round trip.
    if (diagnostics.length) throw new ProjectSettingsError('InvalidSettings', diagnostics.join('\n'));
    const previousToolbar = isRecord(raw.toolbar) ? raw.toolbar : {};
    return {
      ...raw,
      version: 1,
      prompts: isRecord(raw.prompts) ? raw.prompts : { project: '' },
      agentContext: isRecord(raw.agentContext)
        ? raw.agentContext
        : structuredClone(DEFAULT_PROJECT_SETTINGS.agentContext),
      toolbar: { ...previousToolbar, actions: normalizedActions },
    };
  });
}

export async function updateProjectPrompt(
  root: string,
  project: string,
  expectedRevision: string,
): Promise<ProjectSettingsFileSnapshot> {
  if (typeof project !== 'string') {
    throw new ProjectSettingsError('InvalidSettings', 'prompts.project must be a string');
  }
  return updateProjectSettings(root, expectedRevision, (raw) => {
    const previousPrompts = isRecord(raw.prompts) ? raw.prompts : {};
    return {
      ...raw,
      version: 1,
      prompts: { ...previousPrompts, project },
      agentContext: isRecord(raw.agentContext)
        ? raw.agentContext
        : structuredClone(DEFAULT_PROJECT_SETTINGS.agentContext),
      toolbar: isRecord(raw.toolbar) ? raw.toolbar : { actions: [] },
    };
  });
}

export async function updateProjectEntries(
  root: string,
  entries: readonly string[],
  expectedRevision: string,
): Promise<ProjectSettingsFileSnapshot> {
  const normalized = [...new Set(entries)];
  if (!normalized.includes('AGENTS.md')) {
    throw new ProjectSettingsError(
      'InvalidSettings',
      'agentContext.entries must include AGENTS.md',
    );
  }
  const unsupported = normalized.find(
    (entry) => !SUPPORTED_PROJECT_ENTRY_PATHS.includes(entry),
  );
  if (unsupported) {
    throw new ProjectSettingsError(
      'InvalidSettings',
      `Unsupported agent context entry: ${unsupported}`,
    );
  }
  return updateProjectSettings(root, expectedRevision, (raw) => ({
    ...raw,
    version: 1,
    prompts: isRecord(raw.prompts) ? raw.prompts : { project: '' },
    agentContext: { entries: normalized },
    toolbar: isRecord(raw.toolbar) ? raw.toolbar : { actions: [] },
  }));
}

/**
 * Stamp the .iris layout version (layout v2) into settings.json, keeping every
 * other field. Independent from the settings schema `version`.
 */
export async function ensureProjectLayoutVersion(root: string): Promise<ProjectSettingsFileSnapshot> {
  const current = await readProjectSettings(root);
  if (current.error) throw new ProjectSettingsError('InvalidSettings', current.error);
  const file = await readFile(root);
  if (file.text !== null) {
    const parsed = parseSettings(file.text);
    if (parsed.raw?.layoutVersion === LAYOUT_VERSION) return current;
    // Never downgrade a layout stamp written by a newer Iris.
    const disk = parsed.raw?.layoutVersion;
    if (typeof disk === 'number' && disk > LAYOUT_VERSION) return current;
  }
  return updateProjectSettings(root, current.revision, (raw) => ({
    ...raw,
    version: 1,
    layoutVersion: LAYOUT_VERSION,
  }));
}

export async function initializeProjectSettingsFile(
  root: string,
  project: string,
  entries: readonly string[],
  expectedRevision: string,
): Promise<ProjectSettingsFileSnapshot> {
  const initialized = await updateProjectEntries(root, entries, expectedRevision);
  if (initialized.settings.prompts.project === project) return initialized;
  return updateProjectPrompt(root, project, initialized.revision);
}

async function updateProjectSettings(
  root: string,
  expectedRevision: string,
  mutate: (raw: Record<string, unknown>, diagnostics: string[]) => Record<string, unknown>,
): Promise<ProjectSettingsFileSnapshot> {
  return withStructureLock(settingsPath(root), async () => {
    await writeSettingsLocked(root, expectedRevision, mutate);
    return readSettingsLocked(root);
  });
}

async function writeSettingsLocked(
  root: string,
  expectedRevision: string,
  mutate: (raw: Record<string, unknown>, diagnostics: string[]) => Record<string, unknown>,
): Promise<void> {
  const file = await readFile(root);
  if (file.error) throw new ProjectSettingsError('ReadFailed', file.error);
  if (file.revision !== expectedRevision) {
    throw new ProjectSettingsError('WriteConflict', 'Project settings changed on disk; reload and retry');
  }

  let raw: Record<string, unknown> = {};
  let diagnostics: string[] = [];
  if (file.text !== null) {
    const parsed = parseSettings(file.text);
    if (parsed.error || !parsed.raw) {
      throw new ProjectSettingsError('InvalidSettings', parsed.error ?? 'Invalid project settings');
    }
    raw = parsed.raw;
    diagnostics = parsed.diagnostics;
  }
  const next = mutate(raw, diagnostics);
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (Buffer.byteLength(text, 'utf8') > MAX_PROJECT_SETTINGS_BYTES) {
    throw new ProjectSettingsError('InvalidSettings', 'Project settings exceeds the size limit');
  }
  await replaceSettings(root, text, expectedRevision);
}

async function replaceSettings(root: string, text: string, expectedRevision: string): Promise<void> {
  try {
    await writeFileAtomic(settingsPath(root), text, {
      validateBeforeReplace: async () => {
        const latest = await readFile(root);
        if (latest.error || latest.revision !== expectedRevision) {
          throw new ProjectSettingsError('WriteConflict', 'Project settings changed on disk; reload and retry');
        }
      },
    });
  } catch (err) {
    if (err instanceof ProjectSettingsError) throw err;
    throw new ProjectSettingsError(
      'WriteFailed',
      err instanceof Error ? err.message : String(err),
    );
  }
}

// ──────────────────────────────────────────────────────────────────
// Version compatibility + software-prompt high-water mark
// (issue: 实现提示词的版本管理).
// ──────────────────────────────────────────────────────────────────

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

export interface ProjectSettingsVersions {
  settingsVersion: number | null;
  layoutVersion: number | null;
  softwarePrompt: { version: number | null; writtenBy: string | null };
}

/**
 * Raw version markers in settings.json, read even when the file is otherwise
 * unsupported (that is exactly when "written by a newer Iris" matters).
 */
export async function readProjectSettingsVersions(root: string): Promise<ProjectSettingsVersions> {
  const empty: ProjectSettingsVersions = {
    settingsVersion: null,
    layoutVersion: null,
    softwarePrompt: { version: null, writtenBy: null },
  };
  const file = await readFile(root);
  if (file.text === null) return empty;
  let raw: unknown;
  try {
    raw = JSON.parse(file.text);
  } catch {
    return empty;
  }
  if (!isRecord(raw)) return empty;
  const prompt = isRecord(raw.softwarePrompt) ? raw.softwarePrompt : {};
  return {
    settingsVersion: positiveInt(raw.version),
    layoutVersion: positiveInt(raw.layoutVersion),
    softwarePrompt: {
      version: positiveInt(prompt.version),
      writtenBy: typeof prompt.writtenBy === 'string' && prompt.writtenBy.trim() !== ''
        ? prompt.writtenBy.trim()
        : null,
    },
  };
}

/**
 * Raise the project's software-prompt high-water mark. Monotonic: a lower or
 * equal version is a no-op, so an older Iris can never lower it. Returns null
 * when nothing was written.
 */
export async function recordSoftwarePromptVersion(
  root: string,
  version: number,
  writtenBy: string,
  options: { force?: boolean } = {},
): Promise<ProjectSettingsFileSnapshot | null> {
  const current = await readProjectSettings(root);
  if (!current.exists || current.error) return null;
  const versions = await readProjectSettingsVersions(root);
  const disk = versions.softwarePrompt.version ?? 0;
  // Monotonic, except a confirmed downgrade resets it to this build's version.
  if (options.force ? disk === version : disk >= version) return null;
  return updateProjectSettings(root, current.revision, (raw) => ({
    ...raw,
    softwarePrompt: { version, writtenBy },
  }));
}
