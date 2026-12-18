/**
 * @file src/shared/types.ts
 * @purpose Data models shared by main / preload / renderer.
 *
 * M0 scope: settings only. Session / document models arrive in M1/M3.
 */

/** Theme ids shared by settings, CSS palettes, and xterm. */
export type ThemeId =
  | 'rose-pine'
  | 'rose-pine-dawn'
  | 'rose-pine-moon'
  | 'saas-light'
  | 'saas-dark'
  | 'cutie'
  | 'business'
  | 'one-dark-pro'
  | 'dracula'
  | 'tokyo-night'
  | 'catppuccin-mocha'
  | 'catppuccin-latte'
  | 'paper'
  | 'drenched-blossoms';

/** Main-window column framing: three equal cards on a backdrop, one base
 *  sheet with only the detail column raised, or flush full-height columns
 *  whose left/right first rows carry the window chrome (no title bar). */
export type PaneStyle = 'cards' | 'layered' | 'columns' | 'floating';

export type EditorConflictPolicy = 'ask' | 'overwrite';
export type LocalePreference = 'system' | 'zh-CN' | 'en-US';
export type AppLocale = Exclude<LocalePreference, 'system'>;

/**
 * What a session can be listed as in the left pane's sessions area. The first
 * five are states the program reported itself (OSC 7501, or an Iris Agent's own
 * state); the last two are terminals that never reported, told apart by the
 * output heuristic only.
 */
export const RUNNING_SESSION_KINDS = [
  'blocked',
  'working',
  'idle',
  'error',
  'done',
  'unreportedActive',
  'unreportedIdle',
] as const;
export type RunningSessionKind = (typeof RUNNING_SESSION_KINDS)[number];
export type RunningSessionsInclude = Record<RunningSessionKind, boolean>;

/** 'hidden': only sessions whose row the document tree does not render
 *  (folded away, filtered out, or the pane shows files / Git); 'all': every
 *  running session. */
export type RunningSessionsShow = 'hidden' | 'all';

export interface RunningSessionsSettings {
  /** Show the area at the bottom of the left pane (it hides itself when empty). */
  enabled: boolean;
  /** Which kinds of session the area lists; any combination. */
  include: RunningSessionsInclude;
  show: RunningSessionsShow;
  /** Rows shown before the area scrolls; 1–20. */
  maxRows: number;
}

/** 'compact': one header row, Files / Git are toggles, sort and filter sit in
 *  the header (disabled in Git view). 'views': Documents / Files / Git are a
 *  fixed three-way switch and sort / filter move to a tool row above the list. */
export type LeftPaneHeaderLayout = 'compact' | 'views';

export interface LeftPaneSettings {
  headerLayout: LeftPaneHeaderLayout;
  /** Header button for a new workspace; the tree's workspace menu keeps the action. */
  showNewWorkspace: boolean;
  runningSessions: RunningSessionsSettings;
}

export interface Settings {
  version: 1;
  locale: LocalePreference;
  appearance: {
    theme: ThemeId;
    /** Column framing of the main window; independent of the color theme. */
    paneStyle: PaneStyle;
    titleBarStyle: import('./window-chrome').TitleBarStyle;
    /** UI font stack override. '' (default) follows the theme's font
     *  (--theme-font-ui / --theme-font-heading in global.css). */
    uiFontFamily: string;
    /** Terminal font stack (consumed from M3 on, declared now for stability). */
    terminalFontFamily: string;
    terminalFontSize: number;
    /** xterm line-height multiplier (Marina default 1.2). */
    terminalLineHeight: number;
    /** Whole-window zoom. Applied by main via webContents.setZoomFactor —
     *  native Chromium zoom, so popup positioning math stays intact (CSS
     *  zoom is the known popover-misplacement trap). */
    uiZoom: number;
    /** Left-pane presentation (issue 2026-12-11-左栏下方显示所有正在运行的终端). */
    leftPane: LeftPaneSettings;
  };
  behavior: {
    /** Restore the projects that were open at last quit. Off by default so
     *  startup lands on the welcome page and its recent-project list. */
    restoreProjectsOnStartup: boolean;
    /** Terminal selection lands on the clipboard automatically (Marina CPB-C2). */
    selectOnCopy: boolean;
    /** Terminal right click: context menu, or paste straight away. */
    terminalRightClick: 'menu' | 'paste';
    /** Dragging an Iris document into the terminal pastes either its project-
     *  relative path or the existing metadata-prefixed content snapshot. */
    terminalDocDrop: 'path' | 'content';
    /** Check every GFM task checkbox when an issue transitions to Done. */
    autoCheckTodosOnDone: boolean;
    /** Confirm before closing the window while live sessions exist. */
    confirmOnQuit: boolean;
    autoCheckUpdates: boolean;
    /** Enable Crepe's BlockEdit feature: the hover block handle (＋ / drag)
     *  plus the bundled slash menu. Off by default — the handle repositions
     *  on every hovered block and reads as flicker. */
    editorBlockEdit: boolean;
    /** Body text column alignment in the doc editor: 'center' keeps the
     *  reading column centered (default); 'left' hugs it to the left.
     *  The typed header's title/controls track the column either way. */
    editorBodyAlign: 'center' | 'left';
    /** Doc reading-column max-width, in rem. Drives both the Crepe body and
     *  the typed header (single source via the --editor-max-width CSS var).
     *  UI presets: 窄 48 / 中 58 (default) / 宽 72. Clamped to [30, 120]. */
    editorMaxWidth: number;
    /** Save user-authored body/source changes after an idle delay. Explicit
     *  commits, view switches, project switches and quit still flush. */
    editorAutosave: boolean;
    /** Idle delay for editorAutosave, clamped to [300, 10000] ms. */
    editorAutosaveDelayMs: number;
    /** Flush a genuinely dirty editor when focus leaves the editor body. */
    editorSaveOnBlur: boolean;
    /** External disk change while dirty: ask blocks writes and shows recovery
     *  actions; overwrite preserves the historical last-writer-wins policy. */
    editorConflictPolicy: EditorConflictPolicy;
    /** HTML document preview: run page scripts (always sandboxed, opaque
     *  origin, no access to Iris). */
    htmlPreviewScripts: boolean;
    /** HTML document preview: allow remote resources (CDN scripts, styles,
     *  images, fetch). Off keeps previews fully offline. */
    htmlPreviewNetwork: boolean;
  };
  project: {
    /** Absolute paths of the projects open at last quit — one window restored
     *  per entry on startup (multi-window). Empty → a single empty window. */
    openRoots: string[];
    /** Most-recently-used project folders. Independent from openRoots so
     *  closing a window never erases the welcome page's history. */
    recentRoots: string[];
  };
  experimental: {
    /** Embedded Iris Agent is still under development and opt-in. */
    irisAgent: boolean;
    /** Last Iris Agent model the user selected; used as the default for new sessions. */
    irisAgentDefaultModel: IrisAgentModelRef | null;
    /** JTP built-in tool switches. MCP remains unavailable until configured. */
    /** Per-tool enable switches. Built-ins use stable IDs; MCP descriptors use mcp.<server>.<tool>. */
    jtpTools: Record<string, boolean>;
    mcpServers: Array<{ id: string; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }>;
  };
  /**
   * External CLI launchers. Each command runs in the user's shell with the
   * authentication and configuration of the chosen CLI.
   */
  agents: AgentConfig[];
  /**
   * System desktop notifications. Only explicit status signals qualify
   * (OSC 7501 reports and Iris Agent states); the output-silence heuristic
   * never raises one. Nothing is shown while the owning window is focused
   * on the session in question.
   */
  notifications: {
    enabled: boolean;
    /** `blocked` (permission / question / auth) and Iris Agent waits. */
    onAttention: boolean;
    onError: boolean;
    onDone: boolean;
    /** A `done` notice needs at least this much observed work, in seconds [0, 3600]. */
    doneMinSeconds: number;
    /** Flash the taskbar button for attention notices while the window is unfocused. */
    flashTaskbar: boolean;
    /** Play the system notification sound; off sends every notice silently. */
    sound: boolean;
  };
  advanced: {
    /** active → idle silence threshold (Marina-tuned default 2s, min 0.1). */
    activeIdleThresholdSeconds: number;
    /** xterm renderer: 'auto' tries WebGL with DOM fallback; explicit
     *  overrides are the WebGL-compat escape hatch (Marina PER-LINUX).
     *  Applies to newly mounted terminals (sessions remount on switch). */
    terminalRenderer: 'auto' | 'webgl' | 'dom';
  };
}

/** Read-side projection for one welcome-page recent project row. */
export interface RecentProject {
  path: string;
  name: string;
  /** True only when the path is currently accessible and is a directory. */
  exists: boolean;
}

export interface AgentConfig {
  id: string;
  /** Menu label, e.g. "claude". */
  label: string;
  /** Command line executed in the shell; '' means a bare shell. */
  command: string;
  /**
   * How this command's state is learned:
   * - `osc7501` — answer the Program Status Protocol probe and trust reports.
   *   The program stops reporting entirely when the terminal stays silent, so
   *   the setting also owns whether probes are answered.
   * - `activity` (default) — the output/quiet-window heuristic only.
   * With `osc7501`, the pane falls back to output activity when there is
   * no status record, including when an older CLI never sends a report.
   */
  statusProtocol?: 'osc7501' | 'activity';
}

/**
 * App-owned launcher templates. They populate settings but never own a
 * launcher after it has been added: users can edit, duplicate, reorder, or
 * remove every field. Context adapters are intentionally a separate registry.
 */
export const AGENT_PRESETS: readonly AgentConfig[] = [
  { id: 'claude', label: 'claude', command: 'claude', statusProtocol: 'osc7501' },
  // A shared Codex daemon keeps its own environment, losing this terminal's
  // FOCUS_DOC / workspace. Keep the server local to the Iris session.
  { id: 'codex', label: 'codex', command: 'codex --no-daemon', statusProtocol: 'osc7501' },
  { id: 'antigravity', label: 'Antigravity', command: 'agy', statusProtocol: 'osc7501' },
  { id: 'deepseek-harness', label: 'DeepSeek Harness', command: 'dsh --profile tui' },
  { id: 'qwen', label: 'qwen', command: 'qwen' },
  { id: 'cursor', label: 'cursor', command: 'cursor-agent' },
  { id: 'pi', label: 'pi', command: 'pi' },
  {
    id: 'aider',
    label: 'aider',
    command: 'aider',
  },
  {
    id: 'goose',
    label: 'goose',
    command: 'goose run --interactive',
  },
  { id: 'shell', label: 'terminal', command: '' },
];

// ──────────────────────────────────────────────────────────────────
// Context-injection adapter state (round-3 A 条) — agent:injection-state
// ──────────────────────────────────────────────────────────────────

export type HookCliState =
  | 'cli-not-found' // config dir absent — CLI likely not installed
  | 'not-configured' // CLI present, no Iris hook yet
  | 'stale' // an Iris hook exists, but its handler no longer matches the shipped definition
  | 'configured'; // hook matches the current shipped definition

export type FocusScriptState =
  | 'missing'
  | 'stale'
  | 'current';

export interface HookCliInfo {
  id: string;
  label: string;
  configPath: string;
  state: HookCliState;
  /** Human-readable guidance for setup or verification. */
  detail?: string;
}

export interface InjectionState {
  script: { path: string; state: FocusScriptState; hookCommand: string };
  clis: HookCliInfo[];
}

// ──────────────────────────────────────────────────────────────────
// Prompt governance (issue: iris软件提示词治理) — software-prompt:* channels
// ──────────────────────────────────────────────────────────────────

/** State of the `<iris-software>` block in one entry file
 *  (issue: 实现提示词的版本管理).
 *  - no-entry : the file does not exist (AGENTS.md can be created).
 *  - missing  : file exists but carries no block.
 *  - ok       : stamped with this build's version and the exact built-in body.
 *  - outdated : a pristine block from an older protocol — upgraded automatically.
 *  - newer    : written by a newer Iris — never overwritten; upgrade Iris.
 *  - mismatch : same version, different pristine body (a build changed the
 *               template without bumping SOFTWARE_PROMPT_VERSION).
 *  - modified : body was edited by hand (sha stamp no longer matches).
 *  - malformed: a stray, unparsable `<iris-software` fragment is present.
 *  - duplicate: more than one block. */
export type SoftwareBlockStateUi =
  | 'no-entry'
  | 'missing'
  | 'ok'
  | 'outdated'
  | 'newer'
  | 'mismatch'
  | 'modified'
  | 'malformed'
  | 'duplicate'
  | 'write-failed';

export interface SoftwareEntryStatus {
  /** Project-root-relative path. */
  path: string;
  /** The standard entry Iris owns (AGENTS.md); vendor entries are false. */
  isStandard: boolean;
  state: SoftwareBlockStateUi;
  /** Protocol version stamped on disk; null = unstamped or no block. */
  diskVersion: number | null;
}

/** One built-in protocol release (newest first in changelogs). */
export interface ProtocolRelease {
  version: number;
  /** First Iris app version shipping this protocol. */
  minApp: string;
  /** sha256 prefix (12 hex) of the normalized template body. */
  sha: string;
  summary: { en: string; zh: string };
}

/**
 * Whether this Iris build understands everything the project records.
 * `disk` values above `supported` mean the project was last touched by a newer
 * Iris: the app stays read-only for that piece and asks the user to upgrade.
 */
export interface ProjectCompatibility {
  settingsVersion: { disk: number | null; supported: number };
  layoutVersion: { disk: number | null; supported: number };
  softwarePrompt: {
    /** Highest protocol version seen (settings high-water mark or any entry). */
    disk: number | null;
    supported: number;
    /** Iris version that recorded the high-water mark, when known. */
    writtenBy: string | null;
  };
  requiresNewerApp: boolean;
}

export interface PromptSyncAllResult {
  /** Entries whose software block moved from an older protocol. */
  upgraded: Array<{ path: string; from: number }>;
  /** Entries whose software block was left alone because a newer Iris owns it. */
  skippedNewer: string[];
}

export type ProjectPromptStateUi =
  | 'missing'
  | 'synced'
  | 'conflict'
  | 'drifted'
  | 'partial'
  | 'invalid-settings';

export interface ProjectPromptConflict {
  path: string;
  text: string;
}

export type ProjectPromptEntryState =
  | 'synced'
  | 'missing'
  | 'drifted'
  | 'duplicate'
  | 'write-failed';

export interface ProjectPromptEntryStatus {
  path: string;
  isStandard: boolean;
  state: ProjectPromptEntryState;
  text: string | null;
  error: string | null;
}

/** Standalone protocol guides Iris maintains under `.iris/`. */
export type GuideProtocolId = 'settings' | 'document-operations';

export interface GuideProtocolState {
  id: GuideProtocolId;
  path: string;
  version: number;
  diskVersion: number | null;
  state: Exclude<SoftwareBlockStateUi, 'no-entry'>;
  /** Byte-level read guard. Null when the file cannot safely be replaced. */
  revision: string | null;
  diskText: string | null;
  standardText: string;
  changelog: readonly ProtocolRelease[];
  error: string | null;
}

export interface SoftwarePromptState {
  /** One entry per standalone guide, in display order. */
  guideProtocols: GuideProtocolState[];
  /** Canonical app-owned software block, independent of any on-disk drift. */
  softwareText: string;
  /** This build's protocol version, its minimum app version, and history. */
  software: {
    version: number;
    changelog: ProtocolRelease[];
  };
  compatibility: ProjectCompatibility;
  /**
   * `.iris/settings.json` still needs creating (legacy prompt import) or an
   * explicit entry list. Opening a project never does this on its own; the
   * next confirmed prompt sync will. Entries/project state above already
   * describe the result of that pending initialization.
   */
  pendingSettingsInit: boolean;
  /** Present on the state returned by `prompt.sync-all`. */
  lastSync?: PromptSyncAllResult;
  entries: SoftwareEntryStatus[];
  /** Supported entry files not currently enrolled in this project's projection set. */
  availableEntries: string[];
  project: {
    state: ProjectPromptStateUi;
    text: string;
    conflicts: ProjectPromptConflict[];
    entries: ProjectPromptEntryStatus[];
    error: string | null;
  };
}

/** One governed prompt layer's on-disk text (null = file absent). */
export interface PromptLayerContent {
  text: string | null;
  /** Display path shown in the `<iris-*>` tag. */
  path: string;
}

/**
 * Read-only prompt view for settings. Static software/project text comes from
 * entry files; `assembled` contains only the dynamic SessionStart hook output.
 */
export interface ContextPreview {
  /** The standard entry's block; onDisk=false shows the built-in preview. */
  software: { block: string; onDisk: boolean };
  project: PromptLayerContent;
  assembled: string;
}

/** Recursive partial, for settings updates. */
export type DeepPartial<T> = {
  [P in keyof T]?: T[P] extends object ? DeepPartial<T[P]> : T[P];
};

export interface SettingsChangedEvent {
  settings: Settings;
  /** Dotted paths of changed fields, e.g. "appearance.theme". */
  changedKeys: string[];
}

export interface PingResult {
  pong: true;
  echo: unknown;
  /** ISO timestamp produced by the main process. */
  time: string;
  /** Main-process pid — proves the round trip crossed process boundaries. */
  pid: number;
}

export type AppBuildType = 'dev' | 'portable' | 'installed';

export type AppLegalDocumentId = 'license' | 'thirdPartyNotices';

export type AppExternalLinkId = 'source' | 'releases' | 'issues';

/** Trusted product and runtime facts assembled by the main process. */
export interface AppInfo {
  name: string;
  version: string;
  buildType: AppBuildType;
  platform: string;
  arch: string;
  electronVersion: string;
  chromiumVersion: string;
  nodeVersion: string;
  userDataPath: string;
  license: 'MIT';
  copyright: string;
  links: Record<AppExternalLinkId, string>;
}

// ──────────────────────────────────────────────────────────────────
// Workspace, section, and document types returned by the scanner
// ──────────────────────────────────────────────────────────────────

/** The four built-in typed folders. v1 has no custom types. */
export type DocType = 'status' | 'issue' | 'report' | 'misc';

export const DOC_TYPES: readonly DocType[] = ['status', 'issue', 'report', 'misc'];

/**
 * One GFM task-list item, extracted by a literal line parse of a doc body
 * (fenced code excluded). The read side of the todo panel.
 */
export interface DocTodo {
  /** 0-based line index in the FULL file text (frontmatter lines included). */
  line: number;
  checked: boolean;
  /** Task text with list marker and checkbox stripped (display form). */
  text: string;
  /**
   * The exact line as scanned, without its EOL. Write-side surgery compares
   * this against the line on disk before toggling — mismatch means the doc
   * changed since the scan, so refuse and wait for the next scan.
   */
  raw: string;
}

/**
 * One markdown document inside a typed folder. All paths are relative to
 * the project root with forward slashes (the protocol's portable form;
 * conversion to OS paths happens at the fs boundary in main).
 */
export interface IrisDoc {
  /** e.g. ".iris/default/issue/2026-06-10-auth-refactor.md" */
  path: string;
  /** File name, e.g. "2026-06-10-auth-refactor.md" */
  name: string;
  /** The typed folder directly under the workspace root. */
  type: DocType;
  /** Path of the owning workspace dir, e.g. ".iris/default" or ".iris/spike-auth". */
  workspacePath: string;
  /** Section directories below the type folder ('/'-joined); '' = type root. */
  sectionPath: string;
  /** frontmatter `title:`, null when absent/unparseable. */
  title: string | null;
  /** frontmatter `status:` — a SOFT value; render literally, never validate. */
  status: string | null;
  /** Full parsed frontmatter (null when absent or broken). */
  frontmatter: Record<string, unknown> | null;
  /** True when frontmatter exists but failed to parse — degrade, don't hide. */
  frontmatterBroken: boolean;
  /** GFM task-list items in the body (read side of the todo panel). */
  todos: DocTodo[];
  mtimeMs: number;
}

export type PathListKind = 'file' | 'directory';

export type PathListError =
  | 'invalid'
  | 'missing'
  | 'unreadable'
  | 'unsupported-platform';

export interface PathListEntry {
  /** Trimmed path from artifacts.txt or quick-access.txt. */
  storedPath: string;
  size?: number;
  modifiedAt?: number;
  /** Resolved OS path; null when this platform cannot interpret the line. */
  absolutePath: string | null;
  name: string;
  kind: PathListKind | null;
  exists: boolean;
  /** Zero-based line index, used with storedPath as a compare-and-swap identity. */
  line: number;
  error: PathListError | null;
}

export interface WorkspaceQuickAccess {
  workspacePath: string;
  manifestPath: string;
  exists: boolean;
  entries: PathListEntry[];
  diagnostics: Array<{ line: number | null; message: string }>;
}

export interface QuickAccessIdentity {
  workspacePath: string;
  storedPath: string;
  line: number;
}

/** Drop placement relative to another quick-access.txt entry. */
export type QuickAccessPlacement = 'before' | 'after';

export interface QuickAccessMove {
  source: QuickAccessIdentity;
  /** Anchor entry in the same workspace; both lines are compare-and-swap checked. */
  target: Pick<QuickAccessIdentity, 'storedPath' | 'line'>;
  placement: QuickAccessPlacement;
}

/** A path inside a directory entry. `childPath` is portable ('/'-separated)
 *  and relative to the entry; '' addresses the entry itself. */
export interface QuickAccessChildIdentity extends QuickAccessIdentity {
  childPath: string;
}

export interface DirectoryChild {
  name: string;
  /** Portable path relative to the external directory entry. */
  childPath: string;
  absolutePath: string;
  kind: 'file' | 'directory' | 'other';
}

export interface DirectoryListing {
  childPath: string;
  children: DirectoryChild[];
  /** Number of directory items before truncation. */
  total: number;
  truncated: boolean;
}

/**
 * A workspace (layout v2): `.iris/default` or a peer `.iris/<name>` that
 * contains at least one typed folder. Workspaces never nest.
 */
export interface IrisWorkspace {
  /** Relative dir path, e.g. ".iris/default" or ".iris/spike-auth". */
  path: string;
  /** Display name: folder name; the default workspace shows the project name. */
  name: string;
  /** True only for `.iris/default`. */
  isDefault: boolean;
  /** Docs owned by this workspace, grouped by type and section at render time. */
  docs: IrisDoc[];
  /** Every section folder below each typed folder, including empty ones. */
  sections: IrisSection[];
  /** Workspace-level references from the direct child quick-access.txt. */
  quickAccess: WorkspaceQuickAccess;
}

/** A section folder: `.iris/<ws>/<type>/<path>`. Exists on disk, docs or not. */
export interface IrisSection {
  type: DocType;
  /** '/'-joined path relative to the type folder (never ''). */
  path: string;
  /** Position in the parent folder's `order.txt`; null when it is not listed. */
  rank: number | null;
}

/** One document path change produced by doc.move / section.rename. */
export interface DocMove {
  from: string;
  to: string;
}

export type StructureChangeEvent = { id: string; scope: ProjectScope } & (
  | { phase: 'prepare'; paths: string[] }
  | { phase: 'success'; moves: DocMove[] }
  | { phase: 'failure' }
);

export interface DocMoveResult {
  moves: DocMove[];
}

/**
 * section.delete: `keep-docs` removes only the folder and lifts its contents
 * into the parent section; `all` sends the folder and its documents to the
 * system trash.
 */
export type SectionDeleteMode = 'keep-docs' | 'all';

export interface SectionDeleteResult extends DocMoveResult {
  /** Documents sent to the trash (mode `all`). */
  deleted: string[];
}

/** Why a project's .iris/ cannot be projected (the App refuses to open it). */
export interface IrisLayoutError {
  code: 'InvalidLayout';
  message: string;
}

export interface IrisScanResult {
  /** Absolute project root (OS form, display only). */
  projectRoot: string;
  /** Project folder name (root workspace display name). */
  projectName: string;
  /** False when there is no initialized .iris/ (no .iris/default/). */
  hasIris: boolean;
  /** Flat workspace list; the default workspace comes first. Empty unless the layout is v2. */
  workspaces: IrisWorkspace[];
  /** Set when .iris/ uses the legacy or an ambiguous layout; workspaces is then empty. */
  layoutError: IrisLayoutError | null;
  scannedAt: number;
  /**
   * Main-process snapshot order, assigned when the scan started (monotonic
   * per main process). A projection never replaces a snapshot with one whose
   * seq is lower. Absent on hand-built results (tests): always accepted.
   */
  snapshotSeq?: number;
  /**
   * Whether every directory and document could be read. An incomplete scan
   * lists failing subtrees as empty, so a consumer must not treat their
   * absence as deletion (see src/shared/scan-merge.ts). Absent = complete.
   */
  completeness?: IrisScanCompleteness;
}

/** One path a scan could not read (anything but "does not exist"). */
export interface IrisScanIssue {
  /** Project-relative path ('' = the project root itself). */
  path: string;
  /** Node error code, e.g. EACCES / EBUSY / EMFILE; UNKNOWN when absent. */
  code: string;
}

export interface IrisScanCompleteness {
  complete: boolean;
  issues: IrisScanIssue[];
}

/** Identity of the project currently committed to one renderer window. */
export interface ProjectScope {
  /** Canonical absolute root used by main for all project-bound operations. */
  root: string;
  /** Monotonic per-window generation; changes only on a real root switch. */
  generation: number;
}

// ──────────────────────────────────────────────────────────────────
// Project-level App settings (.iris/settings.json)
// ──────────────────────────────────────────────────────────────────

export type ProjectCommandTerminal = 'iris' | 'system';
export type ProjectCommandRepeat = 'new' | 'restart';

export interface ProjectToolbarAction {
  /** Stable and unique within this project. */
  id: string;
  onRepeat?: ProjectCommandRepeat;
  /** Canonical Lucide icon slug, e.g. "rocket" or "database-backup". */
  icon: string;
  /** Human-facing tooltip, accessible name, and overflow-menu label. */
  description: string;
  /** Plain command line executed by the user's host shell. */
  command: string;
  /** Iris root-hub PTY, or an external operating-system terminal. */
  terminal: ProjectCommandTerminal;
}

export interface ProjectSettings {
  version: 1;
  prompts: {
    /** Canonical project guidance projected into managed entry-file blocks. */
    project: string;
  };
  agentContext: {
    /** Explicit project-root entry files receiving both managed prompt layers. */
    entries: string[];
  };
  toolbar: {
    /** Array order is toolbar order, independent of command identity. */
    actions: ProjectToolbarAction[];
  };
}

export interface ProjectSettingsSnapshot {
  settings: ProjectSettings;
  /** SHA-256 of the exact file bytes, or "missing" before first save. */
  revision: string;
  exists: boolean;
  /** Invalid individual actions are omitted from settings and reported here. */
  diagnostics: string[];
  /** Whole-file parse/schema failures block edits until repaired on disk. */
  error: string | null;
  /**
   * One entry per toolbar action, in order. Derived from the machine-level
   * authorization store; never persisted in the project.
   */
  commandTrust: ProjectCommandTrust[];
  /** False when the machine store is unreadable or uses a newer format. */
  trustAvailable: boolean;
}

export interface ProjectCommandTrust {
  /** Digest of the command string, terminal type and repeat policy. */
  digest: string;
  /** This machine remembered this exact command for this project. */
  remembered: boolean;
}

/** What the user is asked to approve, as resolved by the main process. */
export interface ProjectCommandConfirmation {
  /** Single-use; binds the answer to this window, project, command and old session. */
  token: string;
  description: string;
  command: string;
  cwd: string;
  terminal: ProjectCommandTerminal;
  repeat: ProjectCommandRepeat;
  /** Command of the managed run this launch will stop, if any. */
  stops: string | null;
  /** False when this machine cannot store authorizations. */
  canRemember: boolean;
}

/** A project with remembered commands on this machine. */
export interface CommandTrustProject {
  root: string;
  count: number;
}

export interface ProjectPromptUpdateResult {
  snapshot: ProjectSettingsSnapshot;
  prompt: SoftwarePromptState['project'];
}

export type ProjectCommandRunResult = (
  | { kind: 'iris'; session: TerminalSessionInfo }
  | { kind: 'system'; pid: number }
) & {
  /** The command started, but the requested authorization was not saved. */
  rememberFailed?: boolean;
};

/** Renderer boot distinguishes a requested first open from an already-live project. */
export interface WindowBootstrapState {
  requestedRoot: string | null;
  activeScope: ProjectScope | null;
}

/** project.init result — what the idempotent scaffold actually did. */
/** Per-file outcome of writing the `<iris-software>` managed block. */
export interface EntrySync {
  /** Project-root-relative path. */
  path: string;
  action: 'created' | 'updated' | 'unchanged';
}

export interface ProjectInitResult {
  createdFolders: string[];
  /** True only when initialization created .iris/quick-access.txt. */
  createdQuickAccessFile: boolean;
  /** 'appended'/'updated' when AGENTS.md pre-existed; 'created' when written
   *  fresh; 'already-has-section' when its block was already current. */
  agentsMd: 'created' | 'appended' | 'updated' | 'already-has-section';
  /**
   * Vendor-specific entry files present at the project root (e.g. CLAUDE.md),
   * each synced with the `<iris-software>` block. Per the governance decision
   * Iris MAINTAINS the block in vendor entries that already exist; it never
   * creates an absent one (that would grow a zoo).
   */
  vendorEntries: EntrySync[];
  /** All vendor entry files detected at the root (superset of vendorEntries
   *  paths), kept for the UI's "a Claude/Codex/… entry exists" explanation. */
  foreignEntries: string[];
}

/** Raw file-tree escape hatch (left pane toggle). */
export interface RawTreeNode {
  name: string;
  /** Relative path from project root, forward slashes. */
  path: string;
  /** Canonical scan-time OS path used only for local tree/external matching. */
  absolutePath: string;
  kind: 'dir' | 'file';
  /** Filesystem modification time; 0 if metadata could not be read. */
  mtimeMs: number;
  children?: RawTreeNode[];
}

/** doc:read response — frontmatter split from body for rendering. */
export interface DocContent {
  path: string;
  /** Raw file text (source-mode / fallback rendering). */
  raw: string;
  /** Body with frontmatter stripped. */
  body: string;
  frontmatter: Record<string, unknown> | null;
  frontmatterBroken: boolean;
}

// ──────────────────────────────────────────────────────────────────
// Sessions (M3) — model ported from Marina, anchor changed path → doc
// ──────────────────────────────────────────────────────────────────

/**
 * active = a command is producing real output (quiet windows filtered)
 * idle   = waiting at a prompt / waiting for user input
 * exited = process ended; scrollback retained until the user closes it
 */
export type SessionState = 'active' | 'idle' | 'exited';

// ──────────────────────────────────────────────────────────────────
// Program Status Protocol (OSC 7501)
// ──────────────────────────────────────────────────────────────────

/** Program-reported state. `idle` is a real report, but the pane draws
 *  nothing for it — quiet is the resting state. */
export type ProgramStatusState = 'idle' | 'working' | 'blocked' | 'done' | 'error';

/** Why a program is blocked. */
export type ProgramStatusKind = 'permission' | 'question' | 'auth';

/**
 * The record a terminal currently shows: the most demanding stored record
 * (`blocked > error > working > done > idle`, ties → most recent), after app
 * inheritance. Title/msg stay in main — the indicator only needs the state
 * and the reason.
 */
export interface ProgramStatusSnapshot {
  state: ProgramStatusState;
  kind?: ProgramStatusKind;
  progress?: number;
  app?: string;
  /** Record id; absent for the root record. */
  id?: string;
  /** The record's own one-line detail (decoded `msg`), when it sent one. */
  msg?: string;
  updatedAt: number;
}

/** Why a desktop notification is raised. */
export type DesktopNotificationReason = 'attention' | 'error' | 'done';

/** The session a notification leads back to when clicked. */
export interface DesktopNotificationTarget {
  kind: 'terminal' | 'iris-agent';
  sessionId: string;
  scope: ProjectScope;
}

/** Renderer → main: one candidate notification; main applies the policy. */
export interface DesktopNotificationRequest {
  reason: DesktopNotificationReason;
  title: string;
  body: string;
  target: DesktopNotificationTarget;
  /** The session is the one currently shown in this window. */
  viewing: boolean;
  /** Observed work before `done`, when known. */
  durationMs?: number;
}

export type DesktopNotificationSkip =
  | 'disabled'
  | 'reason-disabled'
  | 'too-short'
  | 'viewing'
  | 'throttled'
  | 'unsupported';

export interface DesktopNotificationShowResult {
  shown: boolean;
  skipped?: DesktopNotificationSkip;
}

export interface DesktopNotificationTestResult {
  status: 'sent' | 'failed' | 'unsupported';
  error?: string;
}

export interface TerminalSessionInfo {
  /** Only a dedicated foreground toolbar PTY can be replaced by the same action. */
  toolbarCommand?: { id: string; command: string } | undefined;
  toolbarPositionAt?: number;
  restarting?: boolean;
  /** Use this session's position when applying a replacement creation event. */
  replacesSessionId?: string;
  /** Window-local ordering of the last lifecycle mutation. */
  revision?: number;
  id: string;
  /** Launch shell grammar for literal path drops; absent means unknown. */
  shellKind?: import('./terminal/shell-quoting').TerminalShellKind;
  /**
   * The current UI anchor (借鉴 Marina 的 path↔会话 → 文档↔会话): doc rel
   * path while the document exists. null = workspace-hub session (no
   * FOCUS_DOC injected — the unfocused fallback), including a document session
   * that was automatically moved after its document disappeared.
   */
  docPath: string | null;
  /**
   * UI grouping for hub sessions (docPath null), and the fallback workspace
   * remembered for document sessions: `.iris/default` for the default
   * workspace, or `.iris/<name>` for a peer workspace. Pure left-pane grouping;
   * NEVER injected as FOCUS_DOC and never persisted to disk.
   */
  workspacePath: string | null;
  /** Original document path when the session was auto-reanchored after an
   * external unlink. User-initiated re-anchoring clears this field. */
  orphanedDocPath?: string | null;
  agentId: string;
  /** Stable agent label (e.g. "Claude") — identity, fixed at creation. */
  displayName: string;
  /**
   * Live terminal title reported by the program via OSC 0/2 (shell prompt,
   * Claude Code, vim …), updated in real time; null until the first title
   * event. The session banner shows this; displayName stays the agent label.
   */
  terminalTitle: string | null;
  projectRoot: string;
  projectGeneration: number;
  cols: number;
  rows: number;
  pid: number;
  state: SessionState;
  /**
   * Latest Protocol Status record when the command speaks OSC 7501 and the
   * setting is on; null otherwise. Presence of a record is what switches the
   * document from the output heuristic to the reported state.
   */
  programStatus?: ProgramStatusSnapshot | null;
  /** Close has started; input and resize are no longer accepted. */
  closing?: boolean;
  createdAt: number;
  exitCode?: number;
  exitedAt?: number;
}

export interface SessionOutputPayload {
  scope: ProjectScope;
  sessionId: string;
  /** base64 PTY bytes (8ms aggregation window in main). */
  data: string;
  /** Monotonic per-session sequence of the LAST chunk in this batch. */
  seq: number;
}

/** Atomic main-process snapshot prepared for one renderer replay size. */
export interface SessionReplaySnapshot {
  data: string;
  /** Unfinished VT input, preserving UTF-16 decoder tails across IPC. */
  parserTail?: string;
  continuationState?: import('./terminal/xterm-snapshot-state').XtermSnapshotState;
  lastSeq: number;
  cols: number;
  rows: number;
}

export interface SessionStateChangedPayload {
  revision: number;
  scope: ProjectScope;
  sessionId: string;
  patch: Partial<TerminalSessionInfo>;
}

export interface SessionExitedPayload {
  scope: ProjectScope;
  sessionId: string;
  exitCode: number;
  signal?: number;
}

export interface SessionDestroyedPayload {
  revision: number;
  destroyedAt: number;
  scope: ProjectScope;
  sessionId: string;
  reason: 'user-closed' | 'document-status' | 'project-switched' | 'app-quit' | 'command-restarted';
}

export interface DocumentSessionTarget {
  label: string;
  /** Agent history entries can reopen with the same id. */
  openedRevision?: number;
  kind: 'terminal' | 'iris-agent';
  id: string;
  documentPath: string;
}

export interface SessionListSnapshot {
  revision: number;
  scope: ProjectScope;
  sessions: TerminalSessionInfo[];
}

// ──────────────────────────────────────────────────────────────────
// Iris Agent sessions (second-stage MVP)
// ──────────────────────────────────────────────────────────────────

export type IrisAgentAnchor =
  | { kind: 'document'; path: string }
  | { kind: 'workspace'; path: string };

export type IrisAgentRuntimeState =
  | 'starting'
  | 'ready'
  | 'running'
  | 'waiting-tool'
  | 'retry-wait'
  | 'stopping'
  | 'idle'
  | 'paused';

export interface IrisAgentModelRef {
  provider: string;
  modelId: string;
}

export const IRIS_AGENT_THINKING_LEVELS = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type IrisAgentThinkingLevel = typeof IRIS_AGENT_THINKING_LEVELS[number];
export type IrisAgentReasoningLevel = 'off' | IrisAgentThinkingLevel;
export type IrisAgentReasoningMode = 'effort' | 'budget';

/** Which content kinds a model accepts on the request side. */
export type IrisAgentModelInput = 'text' | 'image';

export interface IrisAgentModelOption extends IrisAgentModelRef {
  name: string;
  api: string;
  reasoning: boolean;
  reasoningLevel?: IrisAgentReasoningLevel;
  supportedReasoningLevels?: IrisAgentReasoningLevel[];
  reasoningMode?: IrisAgentReasoningMode;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  capabilities?: {
    input: IrisAgentModelInput[];
  };
  contextPolicy?: {
    reserveOutputTokens: number;
    keepRecentTokens: number;
    compactTrigger: number;
  };
  source?: 'discovered' | 'manual';
  enabled?: boolean;
  /** Human-readable provider/profile name, when configured by Iris. */
  providerName?: string;
}

export interface IrisAgentModelCatalog {
  models: IrisAgentModelOption[];
  error?: string;
}

export interface IrisAgentProviderCatalog {
  templates: IrisAgentProviderTemplate[];
  profiles: IrisAgentProviderProfileInfo[];
  error?: string;
}

export interface IrisAgentConfiguredModel {
  modelId: string;
  displayName: string;
  /** Explicit provider capability metadata. Required for models not in Pi's catalog. */
  input?: Array<'text' | 'image'>;
  api?: 'openai-responses' | 'anthropic-messages';
  contextWindowTokens: number;
  maxOutputTokens: number;
  reserveOutputTokens: number;
  keepRecentTokens: number;
  compactTrigger: number;
  /** Provider-native request parameters, passed through to pi as-is. */
  customParameters?: Record<string, unknown>;
  supportedReasoningLevels?: IrisAgentReasoningLevel[];
  reasoningMode?: IrisAgentReasoningMode;
  enabled: boolean;
  source: 'discovered' | 'manual';
  lastVerifiedAt?: number;
  verificationError?: string;
}

export interface IrisAgentProviderTemplate {
  id: string;
  name: string;
  sourceProvider: string;
  api: 'openai-responses' | 'anthropic-messages';
  defaultBaseUrl: string;
}

export interface IrisAgentProviderProfileInfo {
  id: string;
  name: string;
  templateId: string;
  baseUrl: string;
  hasCredential: boolean;
  models?: IrisAgentConfiguredModel[];
}

export type IrisAgentPauseReason = 'user' | 'provider' | 'auth' | 'worker' | 'restart' | 'runtime';

export type IrisAgentCardState =
  | 'running'
  | 'completed'
  | 'failed'
  | 'partial'
  | 'stopped'
  | 'unchanged';

export type IrisAgentTaskStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'lost';

/** Renderer-safe summary of an independently running Agent background task. */
export interface IrisAgentTaskView {
  taskId: string;
  sessionId: string;
  intentId: string;
  title: string;
  command: string;
  /** Working directory the command runs in, project-relative when it is inside
   * the project root. The record itself keeps the absolute path. */
  cwd: string;
  status: IrisAgentTaskStatus;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  exitCode?: number | null;
  outputBytes: number;
  logRef?: string;
  error?: string;
}

/**
 * One renderer-facing page of a background task's raw PTY log. The UI reads the
 * log file directly instead of decoding the model-facing `task_get` JSON, and
 * `nextCursor` is a byte offset so an open dialog can keep appending.
 */
export interface IrisAgentTaskLog {
  /** Fresh record projection, so the dialog header never depends on a session
   * event having arrived for the same bytes. */
  task: IrisAgentTaskView;
  data: string;
  /** Byte offset just past `data`; the cursor for the next incremental read. */
  nextCursor: number;
  /** Bytes before `data` that this window left out. */
  hasOlder: boolean;
  /** Total bytes in the log file, which can lead the record's own counter. */
  outputBytes: number;
  /** Some of the log is outside `data` (an older prefix or a newer tail). */
  truncated: boolean;
}

/**
 * Image MIME types Iris stores as Agent attachments. Mirrors the document
 * asset allow-list: SVG is deliberately absent because its active content
 * surface is much larger than a raster bitmap's.
 */
export const IRIS_AGENT_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
] as const;

export type IrisAgentImageMimeType = typeof IRIS_AGENT_IMAGE_MIME_TYPES[number];

/**
 * One immutable image held by a Session. The bytes live in the Session's own
 * artifact directory keyed by `id`; nothing else carries them, so the journal
 * stays small and a re-read of a changed file can never rewrite history.
 */
export interface IrisAgentAttachment {
  /** Content-addressed identity: the sha256 of the stored bytes. */
  id: string;
  /** Original file name, for display only; never used to build a path. */
  name: string;
  mimeType: IrisAgentImageMimeType;
  bytes: number;
  width?: number;
  height?: number;
}

export interface IrisAgentUserView {
  id: string;
  content: string;
  createdAt: number;
  contextAvailable: boolean;
  contextTitle?: string;
  /** Images this request carried, in order. Bytes are resolved by attachment id. */
  attachments?: IrisAgentAttachment[];
}

export interface IrisAgentLocalRetrievalItemView {
  id: string;
  kind: 'file' | 'query';
  label: string;
  path?: string;
  detail?: string;
  state: 'running' | 'completed' | 'failed' | 'canceled';
  error?: string;
  errorDetail?: string;
  terminalId?: string;
  /** Present when this retrieval returned image bytes instead of text. */
  image?: IrisAgentAttachment;
}

export interface IrisAgentTerminalView {
  id: string;
  toolActivityId: string;
  command: string;
  cwd: string;
  revealed: boolean;
  state: 'running' | 'exited';
  outcome?: 'success' | 'command-failed' | 'launch-failed' | 'timeout' | 'canceled';
  exitCode?: number | null;
  startedAt: number;
  completedAt?: number;
  userInput: boolean;
}

export interface IrisAgentTerminalOutputPayload {
  sessionId: string;
  terminalId: string;
  /**
   * Delivery sequence owned by main's per-terminal output batcher. It is NOT a
   * byte offset: a consumer dedupes live payloads against the `seq` a replay
   * snapshot reported.
   */
  seq: number;
  data: string;
}

export interface IrisAgentTerminalReplay {
  data: string;
  parserTail?: string;
  continuationState?: import('./terminal/xterm-snapshot-state').XtermSnapshotState;
  /** Last sequence already contained in `data`; live payloads above it follow. */
  seq: number;
}

export type IrisAgentCardView =
  | {
      kind: 'local-retrieval';
      id: string;
      state: IrisAgentCardState;
      items: IrisAgentLocalRetrievalItemView[];
    }
  | {
      kind: 'file-change';
      id: string;
      state: IrisAgentCardState;
      path: string;
      tool: 'edit' | 'write';
      action: 'created' | 'updated' | 'unchanged' | 'attempted';
      diff?: string;
      detail?: string;
      error?: string;
    }
  | {
      kind: 'terminal-operation';
      id: string;
      state: IrisAgentCardState;
      command: string;
      cwd: string;
      detail?: string;
      error?: string;
      errorDetail?: string;
      terminalId?: string;
    }
  | {
      kind: 'task';
      id: string;
      taskId: string;
      title: string;
      command: string;
      state: Extract<IrisAgentCardState, 'running' | 'completed' | 'failed' | 'stopped'>;
      status: IrisAgentTaskStatus;
      outputBytes: number;
      logRef?: string;
      error?: string;
    }
  | {
      kind: 'agent-reply';
      id: string;
      state: Extract<IrisAgentCardState, 'running' | 'completed' | 'failed' | 'stopped'>;
      content: string;
      error?: string;
      excludedFromContext: boolean;
    };

export interface IrisAgentIntentView {
  id: string;
  state: 'running' | 'paused' | 'completed' | 'superseded';
  user: IrisAgentUserView;
  cards: IrisAgentCardView[];
  canFork: boolean;
  canForkFromInput?: boolean;
}

/**
 * The window this Session's context is measured against. Main resolves it from
 * the same budget the compaction preflight uses, so the indicator never joins
 * the model catalog to learn its denominator.
 */
export interface IrisAgentContextBudget {
  windowTokens: number;
  triggerTokens: number;
}

/**
 * Occupancy of the context window. `reported` is the provider's own prompt-side
 * counter; `estimated` is the same request projection the compaction trigger
 * uses. The window itself lives in `IrisAgentContextBudget`.
 */
export interface IrisAgentContextUsage {
  usedTokens: number;
  measurement: 'reported' | 'estimated';
  updatedAt: number;
}

export interface IrisAgentSessionInfo {
  id: string;
  kind: 'iris-agent';
  anchor: IrisAgentAnchor;
  /** The exact provider/model used whenever this Session starts a Worker. */
  model: IrisAgentModelRef | null;
  /** Lineage is informational; the parent Session remains fully independent. */
  parentSessionId?: string;
  forkedFromIntentId?: string;
  projectRoot: string;
  projectGeneration: number;
  displayName: string;
  state: IrisAgentRuntimeState;
  createdAt: number;
  updatedAt: number;
  /**
   * Set once this instance is closed. A closed Session keeps its whole Trace and
   * history but is no longer projected as a live session; it is reachable from
   * the anchor's history list until it is reopened.
   */
  closedAt?: number;
  /** Strictly monotonic canonical state revision. */
  revision: number;
  /** Identifies the currently active Worker incarnation for ephemeral events. */
  workerEpoch: number;
  currentIntentId: string | null;
  pause?: {
    reason: IrisAgentPauseReason;
    message: string;
  };
  supervisionAlert?: {
    terminalId: string;
    evidence: string;
    createdAt: number;
  };
  /** The window and compaction trigger this Session is measured against. */
  contextBudget?: IrisAgentContextBudget;
  /** Absent until the first request is assembled for this Session. */
  contextUsage?: IrisAgentContextUsage;
  intents: IrisAgentIntentView[];
  tasks?: IrisAgentTaskView[];
  queuedIntentCount?: number;
  terminals: IrisAgentTerminalView[];
  canRewindLatestIntent: boolean;
  selfHostingEligible: false;
}

export type IrisJsonValue =
  | string
  | number
  | boolean
  | null
  | IrisJsonValue[]
  | { [key: string]: IrisJsonValue };

export interface IrisAgentProviderContextCall {
  index: number;
  capturedAt: number;
  provider: string;
  model: string;
  api: string;
  reasoning?: {
    configured: IrisAgentReasoningLevel;
    effective: IrisAgentReasoningLevel;
    downgradeReason?: string;
  };
  payload: IrisJsonValue;
}

export interface IrisAgentProviderContextBundle {
  schemaVersion: 3;
  kind: 'provider-context-bundle';
  sessionId: string;
  intentId: string;
  createdAt: number;
  assembledInput: { available: boolean };
  contextStage: 'provider-payload';
  compaction: 'disabled';
  runtimeIdentity?: {
    appVersion: string;
    protocolVersion: number;
    sessionRevision: number;
    workerEpoch: number;
  };
  calls: Array<{
    index: number;
    capturedAt: number;
    provider: string;
    model: string;
    api: string;
    jsonFile: string;
    textFile: string;
    sha256: string;
  }>;
}

export interface IrisAgentListSnapshot {
  scope: ProjectScope;
  sessions: IrisAgentSessionInfo[];
}

/**
 * One row of an anchor's Agent history. Both live and closed Sessions appear;
 * `closed` distinguishes "switch back into it" from "already open". The entry
 * is deliberately metadata-only, so listing history never has to load a whole
 * archived Session.
 */
export interface IrisAgentHistoryEntry {
  id: string;
  anchor: IrisAgentAnchor;
  displayName: string;
  state: IrisAgentRuntimeState;
  closed: boolean;
  createdAt: number;
  updatedAt: number;
  /** Intents on the Session's active Trace, i.e. what a restore would inherit. */
  intentCount: number;
  /** Preview of the most recent user input; empty for a Session with none. */
  lastUserMessage: string;
  parentSessionId?: string;
}

export type IrisAgentSessionHeaderView = Omit<IrisAgentSessionInfo, 'revision' | 'intents'>;
export type IrisAgentIntentHeaderView = Omit<IrisAgentIntentView, 'cards'>;

export type IrisAgentCardPatch =
  | { operation: 'upsert'; index: number; card: IrisAgentCardView }
  | { operation: 'remove'; cardId: string };

export type IrisAgentIntentPatch =
  | { operation: 'remove'; intentId: string }
  | {
      operation: 'upsert';
      index: number;
      intent: IrisAgentIntentHeaderView;
      cards: IrisAgentCardPatch[];
    };

export type IrisAgentSessionProjectionUpdate =
  | { kind: 'snapshot'; session: IrisAgentSessionInfo }
  | {
      kind: 'patch';
      sessionId: string;
      baseRevision: number;
      revision: number;
      session: IrisAgentSessionHeaderView;
      intents: IrisAgentIntentPatch[];
    };

export interface IrisAgentSessionChangedPayload {
  scope: ProjectScope;
  update: IrisAgentSessionProjectionUpdate;
}

export type IrisAgentLivePhase = 'requesting' | 'thinking' | 'generating';

/** Ephemeral provider progress. It is never part of the canonical Session revision. */
export interface IrisAgentPhaseChangedPayload {
  scope: ProjectScope;
  sessionId: string;
  intentId: string;
  workerEpoch: number;
  providerMessageId?: string;
  phase: IrisAgentLivePhase | null;
  startedAt: number;
}

export interface IrisAgentSessionDestroyedPayload {
  scope: ProjectScope;
  sessionId: string;
}

/** One main-process commit result for initial open, same-root refresh, or switch. */
export interface ProjectOpenResult {
  sessionRevision?: number;
  scope: ProjectScope;
  scan: IrisScanResult;
  sessions: TerminalSessionInfo[];
  /** Configuration captured inside the same serialized project-open transaction. */
  projectSettings: ProjectSettingsSnapshot;
}

/** Batched fs change notification pushed by main (already debounced). */
export interface FsIrisChangedEvent {
  projectRoot: string;
  /** Added by the window broadcast adapter; absent only inside ProjectManager. */
  projectGeneration?: number;
  /** Coarse change kinds; M1 projections just rescan. */
  changes: Array<{ kind: 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir'; path: string }>;
  /**
   * Set when the event is not a list of observed changes but a request to
   * re-read everything: the watcher (re)became ready, so changes made while
   * it was not watching were never reported. `changes` is then empty.
   */
  resync?: FsResyncReason;
}

export type FsResyncReason = 'watcher-ready' | 'project-committed';

/** Why the renderer asked for a scan (diagnostics only). */
export type ScanReason =
  | 'open'
  | 'restore'
  | 'fs-event'
  | 'resync'
  | 'focus'
  | 'periodic'
  | 'manual'
  | 'retry'
  | 'command';

/** Safe projection of a local image for the sandboxed renderer. */
export interface DocImageResult {
  dataUrl: string | null;
  error: 'invalid-path' | 'unsupported-type' | 'too-large' | 'read-failed' | null;
}

/**
 * One image the user attached to a request, exactly as the renderer sends it.
 * Only the display name and the bytes cross the boundary: main sniffs the real
 * MIME type and pixel size from the bytes, so a renderer cannot mislabel an
 * upload or claim dimensions it does not have.
 */
export interface IrisAgentAttachmentUpload {
  name: string;
  dataBase64: string;
}

/**
 * One stored Agent image projected for the renderer. Main resolves the bytes
 * from its own attachment index, so the renderer only ever supplies ids and
 * never a path or a MIME type it could lie about.
 */
export interface IrisAgentAttachmentData {
  dataUrl: string | null;
  error: 'not-found' | 'read-failed' | null;
}

// ──────────────────────────────────────────────────────────────────
// Document companion assets
// ──────────────────────────────────────────────────────────────────

export type AssetKind = 'image' | 'attachment' | 'directory';

export interface ArtifactEntry {
  /** Manifest spelling at the root, path relative to the registered folder below it. */
  path: string;
  /** Canonical absolute target for comparing aliases and copying paths. */
  absolutePath?: string;
  modifiedAt?: number;
  name: string;
  kind: PathListKind | null;
  origin?: 'resource' | 'document' | 'project' | 'outside';
  projectPath?: string;
  error?: PathListError | null;
  markdownUrl?: string;
  exists: boolean;
  size: number | null;
}

export interface AssetEntry {
  /** Project-relative path inside the document companion directory. */
  path: string;
  absolutePath: string;
  modifiedAt?: number;
  /** Markdown URL for the internal companion file. */
  markdownUrl: string;
  name: string;
  kind: AssetKind;
  mimeType: string;
  size: number | null;
  referenceCount: number;
  exists: boolean;
}

export interface AssetFolderRequest {
  docPath: string;
  /** A registered artifact or a managed resource, never a free-form directory. */
  targetPath: string;
  childPath: string;
}

export interface AssetFolderListing {
  children: ArtifactEntry[];
  total: number;
}

export interface AssetInventory {
  docPath: string;
  /** Project-relative companion directory, whether or not it exists yet. */
  directoryPath: string;
  directoryExists: boolean;
  /** Hash of the exact list contents, including comments and duplicate spellings. */
  revision: string;
  /** Positions in the LF-normalized source, including the frontmatter. */
  references: Array<{ absolutePath: string; offset: number }>;
  sourceRevision: string;
  assets: AssetEntry[];
  artifacts: ArtifactEntry[];
}

export type ArtifactChange =
  | { kind: 'register' | 'remove'; paths: string[] }
  | { kind: 'replace'; path: string; targetPath: string }
  | { kind: 'undo'; token: string };

export interface ArtifactEdit {
  docPath: string;
  revision: string;
  change: ArtifactChange;
}

export interface ArtifactEditResult {
  changed: number;
  undoToken?: string;
}

export interface AssetImage {
  bytes: Uint8Array;
  mimeType: string;
}

export interface AssetImportPayload {
  docPath: string;
  /** Existing subdirectory relative to the document's own companion directory. */
  folder?: string;
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface AssetImportResult {
  path: string;
  markdownUrl: string;
  name: string;
  kind: AssetKind;
  mimeType: string;
  size: number;
}

// ──────────────────────────────────────────────────────────────────
// Git Source Control
// ──────────────────────────────────────────────────────────────────

export type GitResourceGroup = 'merge' | 'index' | 'workingTree' | 'untracked';

export interface GitResource {
  path: string;
  originalPath?: string;
  /** Git porcelain XY status (or `??` for an untracked file). */
  status: string;
  group: GitResourceGroup;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
}

export type GitErrorCode =
  | 'GitUnavailable'
  | 'NotRepository'
  | 'UnsafeRepository'
  | 'PermissionDenied'
  | 'RepositoryLocked'
  | 'Timeout'
  | 'ConfigurationError'
  | 'NoStagedChanges'
  | 'HookFailed'
  | 'CommitRejected'
  | 'SigningFailed'
  | 'BranchConflict'
  | 'CommandFailed';

export interface GitSnapshotError {
  code: GitErrorCode;
  message: string;
  retryable: boolean;
}

export interface GitSnapshot {
  available: boolean;
  projectRoot: string | null;
  /** Absolute root of the complete worktree represented by this snapshot. */
  root: string | null;
  gitDir: string | null;
  commonDir: string | null;
  repositoryId: string | null;
  /** Monotonic within a repository identity; stale responses have lower revisions. */
  revision: number;
  /** The last valid projection is being shown after a refresh failure. */
  stale: boolean;
  branch: string | null;
  head: string | null;
  detached: boolean;
  ahead: number;
  behind: number;
  branches: GitBranchInfo[];
  groups: Record<GitResourceGroup, GitResource[]>;
  error: GitSnapshotError | null;
}

export interface GitChangedEvent {
  projectScope: ProjectScope | null;
}
