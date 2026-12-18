/**
 * @file src/main/ipc.ts
 * @purpose Register all ipcMain handlers and wire main → renderer event
 *   broadcasts. One registration function called once from index.ts.
 *
 * Channel names come from @shared/protocol; payload/response types from
 * @shared/types. The renderer reaches the verb channels through front-cpu's
 * `ipc` executor (instructions declare `config: { channel }`); the query
 * channels are projection reads called directly by stores/ISRs.
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain as electronIpcMain,
  shell,
} from 'electron';
import { stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { CHANNELS, EVENTS, type WindowEditAction } from '@shared/protocol';
import type { JtpBuiltinResult } from '@shared/agent-protocol';
import { describeDocumentSession } from '@shared/document-status';
import { mainT } from './i18n';
import { sendToWindow } from './window-send';
import { grantHtmlPreview } from './html-doc-protocol';
import type {
  AssetImportPayload,
  AssetImportResult,
  AssetInventory,
  AppExternalLinkId,
  AppInfo,
  AppLegalDocumentId,
  DeepPartial,
  DocContent,
  DocumentSessionTarget,
  PathListEntry,
  QuickAccessChildIdentity,
  DirectoryListing,
  QuickAccessMove,
  QuickAccessIdentity,
  FsIrisChangedEvent,
  GitChangedEvent,
  GitSnapshot,
  IrisAgentListSnapshot,
  IrisAgentAnchor,
  IrisAgentHistoryEntry,
  IrisAgentAttachmentData,
  IrisAgentAttachmentUpload,
  IrisAgentModelCatalog,
  IrisAgentProviderCatalog,
  IrisAgentPhaseChangedPayload,
  IrisAgentSessionChangedPayload,
  IrisAgentSessionDestroyedPayload,
  IrisAgentSessionInfo,
  IrisAgentTaskLog,
  IrisAgentTerminalReplay,
  IrisAgentTerminalOutputPayload,
  IrisScanResult,
  ScanReason,
  PingResult,
  ProjectOpenResult,
  ProjectPromptUpdateResult,
  CommandTrustProject,
  ProjectCommandConfirmation,
  ProjectCommandRunResult,
  ProjectSettingsSnapshot,
  ProjectScope,
  ProjectToolbarAction,
  RawTreeNode,
  RecentProject,
  SessionExitedPayload,
  SessionDestroyedPayload,
  TerminalSessionInfo,
  SessionListSnapshot,
  SessionOutputPayload,
  SessionStateChangedPayload,
  Settings,
  SettingsChangedEvent,
  WindowBootstrapState,
} from '@shared/types';
import { appDataDir, type SettingsManager } from './settings-manager';
import type { ProjectManager } from './project-manager';
import { checkRendererBuild } from './build-check';
import type { BuildCheckResult } from '@shared/build-info';
import type { GitManager } from './git-manager';
import type { TerminalSessionManager } from './terminal-session-manager';
import type { IrisAgentSessionManager } from './agent/session-manager';
import {
  detachTerminalOutput,
  shouldForwardTerminalOutput,
  type TerminalOutputAttachment,
} from './terminal/output-attachment';
import { injectionState, installFocusScript, installHook, removeHook } from './agent-injection';
import {
  allContexts,
  contextForWebContents,
  persistOpenRoots,
  requireContext,
  type WindowContext,
} from './window-context';
import {
  irisPiAgentDir,
  loadIrisProviderCatalog,
  loadIrisModelCatalog,
} from './agent/pi-adapter';
import {
  addIrisAgentProviderProfile,
  removeIrisAgentProviderProfile,
  updateIrisAgentProviderProfileApiKey,
  updateIrisAgentProviderModels,
} from './agent/provider-profiles';
import { logger } from './logger';
import { CommandTrustStore, commandDigest, effectiveRepeat } from './command-trust';
import { enqueueProjectSwitch } from './project-switch';
import { createPlatformServices } from './platform';
import { childEnvironment } from './platform/child-env';
import {
  buildAppInfo,
  externalLink,
  externalUrl,
  legalDocumentPath,
  readProductManifest,
} from './app-info';
import { getBuildType } from './build-type';
import type {
  HealthDomain,
  IpcRequest,
  IpcRequestMeta,
  IpcResult,
  ServiceHealthChangedEvent,
} from '@shared/app-error';
import { serializeIpcError } from './ipc-error';
import { AppError } from '@shared/app-error';
import { JTP_BUILTIN_DESCRIPTORS } from './jtp/builtin-descriptors';
import type { JtpEvent } from './jtp/protocol';
import { JtpMcpProvider, discoverMcpDescriptors } from './agent/mcp-provider';

type RawIpcHandler = (
  event: Electron.IpcMainInvokeEvent,
  ...args: any[]
) => any;

function isRequestEnvelope(value: unknown): value is IpcRequest<unknown> {
  if (!value || typeof value !== 'object') return false;
  const meta = (value as { meta?: unknown }).meta;
  return Boolean(
    meta &&
      typeof meta === 'object' &&
      typeof (meta as { requestId?: unknown }).requestId === 'string',
  );
}

export function registerIpcHandler(channel: string, handler: RawIpcHandler): void {
  electronIpcMain.handle(channel, async (event, rawRequest: unknown): Promise<IpcResult<unknown>> => {
    const request = isRequestEnvelope(rawRequest)
      ? rawRequest
      : {
          meta: { requestId: randomUUID() } satisfies IpcRequestMeta,
          payload: rawRequest,
        };
    try {
      const value: unknown = await handler(event, request.payload);
      return { ok: true, value };
    } catch (error) {
      const serialized = serializeIpcError(channel, error, request.meta, randomUUID());
      // In-flight terminal I/O can arrive after close begins or after its
      // destruction receipt. Preserve the rejection without logging a fault.
      const retiredSessionIo = (channel === CHANNELS.SESSION_INPUT || channel === CHANNELS.SESSION_RESIZE) &&
        (serialized.code === 'SessionClosing' ||
          (serialized.code === 'SessionNotFound' && Boolean((serialized.details as { lastClosure?: unknown } | undefined)?.lastClosure)));
      const expiredReplay = channel === CHANNELS.SESSION_SCROLLBACK && serialized.code === 'ReplayAttachmentExpired';
      if (!retiredSessionIo && !expiredReplay) logger.error(
        'ipc',
        `${channel} failed code=${serialized.code} request=${serialized.requestId} incident=${serialized.incidentId}` +
          (serialized.correlationId ? ` correlation=${serialized.correlationId}` : '') +
          (channel.startsWith('session:') && serialized.details ? ' ' + JSON.stringify(serialized.details) : ''),
        error,
      );
      return { ok: false, error: serialized };
    }
  });
}

// Keep the registration call sites compact while ensuring every channel uses
// the same serialization and logging boundary.
const ipcMain = { handle: registerIpcHandler };

type ProjectScopedPayload = { expectedScope: ProjectScope | null };

function sameScope(a: ProjectScope | null, b: ProjectScope | null): boolean {
  return a?.root === b?.root && a?.generation === b?.generation;
}

/** Main is the authorization boundary; CPU locks are ordering, not trust. */
function requireProjectScope(
  ctx: WindowContext,
  payload: ProjectScopedPayload,
  channel: string,
): ProjectScope {
  if (ctx.closing) throw new AppError('ipc', 'WindowClosing', `[${channel}] window is closing`);
  if (ctx.projectSwitching) throw new AppError('project', 'ProjectSwitchInProgress', `[${channel}] project switch in progress`);
  if (!sameScope(payload.expectedScope, ctx.projectScope)) {
    throw new AppError('project', 'StaleProjectScope', `[${channel}] stale project scope`);
  }
  const scope = ctx.projectScope;
  if (!scope || ctx.projectManager.getRoot() !== scope.root) {
    throw new Error(`[${channel}] no committed project is open`);
  }
  return scope;
}

function resolveProjectItemPath(scope: ProjectScope, itemPath: string, channel: string): string {
  if (!itemPath || isAbsolute(itemPath)) {
    throw new Error(`[${channel}] path must be project-relative`);
  }
  const target = resolve(scope.root, itemPath);
  const rel = relative(scope.root, target);
  if (rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error(`[${channel}] path is outside the active project`);
  }
  return target;
}

function sessionsForScope(ctx: WindowContext, scope: ProjectScope): TerminalSessionInfo[] {
  return ctx.terminalSessionManager
    .list()
    .filter(
      (session) =>
        session.projectRoot === scope.root &&
        session.projectGeneration === scope.generation,
    );
}

function requireSessionInScope(
  ctx: WindowContext,
  sessionId: string,
  scope: ProjectScope,
  channel: string,
): TerminalSessionInfo {
  const session = ctx.terminalSessionManager.get(sessionId);
  if (!session || session.projectRoot !== scope.root || session.projectGeneration !== scope.generation) {
    const code = !session ? 'SessionNotFound' : session.projectRoot !== scope.root
      ? 'SessionProjectMismatch' : 'SessionGenerationMismatch';
    const closure = !session ? ctx.terminalSessionManager.lastClosure(sessionId) : undefined;
    const details = {
      ...(closure && sameScope(closure.scope, scope) ? { lastClosure: closure } : {}),
      channel, sessionId, windowId: ctx.win.id, requestScope: scope, activeScope: ctx.projectScope,
      sessionScope: session ? { root: session.projectRoot, generation: session.projectGeneration } : null,
    };
    throw new AppError('session', code, !session ? mainT('errors.sessionClosed') : mainT('errors.sessionScopeChanged'), { details });
  }
  return session;
}

/**
 * Normalizes the attachment part of an Agent send payload. This is the trust
 * boundary: anything malformed is rejected here rather than carried deeper,
 * and the shape is reduced to exactly what the manager accepts, so a renderer
 * cannot smuggle extra fields past the manager's own validation.
 */
function readAttachmentUploads(value: unknown): IrisAgentAttachmentUpload[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error(`[${CHANNELS.IRIS_AGENT_SEND}] attachments must be an array`);
  }
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`[${CHANNELS.IRIS_AGENT_SEND}] attachment ${String(index)} is invalid`);
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.name !== 'string' || typeof record.dataBase64 !== 'string') {
      throw new Error(`[${CHANNELS.IRIS_AGENT_SEND}] attachment ${String(index)} is invalid`);
    }
    return { name: record.name, dataBase64: record.dataBase64 };
  });
}

export function registerIpcHandlers(
  settingsManager: SettingsManager,
  commandTrust: CommandTrustStore = new CommandTrustStore(null),
): void {
  // One in-flight replacement per canonical project root and action, across windows.
  const restarts = new Map<string, {
    ctx: WindowContext;
    epoch: number;
    generation: number;
    digest: string;
    previous: string | null;
    run: Promise<TerminalSessionInfo>;
  }>();
  // One-time answers to a confirmation the main process described itself.
  const confirmations = new Map<string, {
    ctx: WindowContext;
    epoch: number;
    root: string;
    generation: number;
    digest: string;
    actionId: string;
    previous: string | null | undefined;
    trustRevision: number;
    expires: number;
  }>();
  commandTrust.onChange((root) => {
    for (const window of allContexts()) sendToWindow(window.win, EVENTS.COMMAND_TRUST_CHANGED, { root });
  });
  // Per-window handlers (project / session / doc / styles / software-prompt /
  // shell) resolve the calling window's managers from event.sender via
  // requireContext(event). Machine-level handlers (settings / machine / agent
  // install / perf / clipboard / window chrome) stay global below.
  ipcMain.handle(CHANNELS.APP_PING, (_event, payload: unknown): PingResult => {
    return {
      pong: true,
      echo: payload,
      time: new Date().toISOString(),
      pid: process.pid,
    };
  });
  ipcMain.handle(CHANNELS.IRIS_AGENT_TOOLS, async () => {
    const enabled = settingsManager.get().experimental.jtpTools;
    const builtins = JTP_BUILTIN_DESCRIPTORS.map((tool) => ({ id: tool.id, title: tool.title, description: tool.description, provider: tool.provider, enabled: enabled[tool.id as keyof typeof enabled] ?? tool.enabledByDefault }));
    const mcpTools: Array<{ id: string; title: string; description: string; provider: string; enabled: boolean }> = [];
    for (const server of settingsManager.get().experimental.mcpServers) {
      const provider = new JtpMcpProvider(server);
      try {
        const descriptors = await discoverMcpDescriptors(provider, server.id);
        for (const descriptor of descriptors) {
          mcpTools.push({
            id: descriptor.id,
            title: descriptor.title,
            description: descriptor.description,
            provider: descriptor.provider,
            enabled: enabled[descriptor.id as keyof typeof enabled] ?? descriptor.enabledByDefault,
          });
        }
      } catch {
        mcpTools.push({ id: `mcp.${server.id}`, title: server.id, description: 'MCP server unavailable.', provider: `mcp:${server.id}`, enabled: false });
      } finally {
        await provider.close();
      }
    }
    return [...builtins, ...mcpTools];
  });

  const currentAppInfo = (): AppInfo =>
    buildAppInfo(
      {
        version: app.getVersion(),
        buildType: getBuildType(),
        platform: process.platform,
        arch: process.arch,
        electronVersion: process.versions.electron ?? '',
        chromiumVersion: process.versions.chrome ?? '',
        nodeVersion: process.versions.node,
        userDataPath: app.getPath('userData'),
      },
      readProductManifest(app.getAppPath()),
    );

  ipcMain.handle(CHANNELS.APP_INFO, (): AppInfo => currentAppInfo());
  ipcMain.handle(
    CHANNELS.APP_BUILD_CHECK,
    (_event, payload: { rendererBuildId?: unknown }): Promise<BuildCheckResult> =>
      checkRendererBuild(
        typeof payload?.rendererBuildId === 'string' ? payload.rendererBuildId : 'unknown',
        { dev: !app.isPackaged, appRoot: app.getAppPath() },
      ),
  );
  ipcMain.handle(CHANNELS.PLATFORM_CAPABILITIES, () => createPlatformServices().capabilities);

  ipcMain.handle(
    CHANNELS.APP_OPEN_LEGAL_DOCUMENT,
    async (_event, payload: { id: AppLegalDocumentId }): Promise<void> => {
      const target = legalDocumentPath(
        {
          appPath: app.getAppPath(),
          resourcesPath: process.resourcesPath,
          packaged: app.isPackaged,
        },
        payload?.id,
      );
      const metadata = await stat(target).catch(() => null);
      if (!metadata?.isFile()) {
        throw new Error(`[${CHANNELS.APP_OPEN_LEGAL_DOCUMENT}] document is unavailable`);
      }
      const error = await shell.openPath(target);
      if (error) throw new Error(`[${CHANNELS.APP_OPEN_LEGAL_DOCUMENT}] ${error}`);
    },
  );

  ipcMain.handle(
    CHANNELS.APP_OPEN_EXTERNAL_LINK,
    async (_event, payload: { id: AppExternalLinkId }): Promise<void> => {
      await shell.openExternal(externalLink(currentAppInfo(), payload?.id));
    },
  );

  ipcMain.handle(CHANNELS.APP_REVEAL_USER_DATA, async (): Promise<void> => {
    const error = await shell.openPath(app.getPath('userData'));
    if (error) throw new Error(`[${CHANNELS.APP_REVEAL_USER_DATA}] ${error}`);
  });

  ipcMain.handle(CHANNELS.SETTINGS_GET, (): Settings => settingsManager.get());

  ipcMain.handle(
    CHANNELS.SETTINGS_UPDATE,
    (_event, partial: DeepPartial<Settings>): Settings => {
      settingsManager.update(partial);
      return settingsManager.get();
    },
  );

  /**
   * Find the clicked button in the current file. Order, icons and descriptions
   * may have changed since the renderer's snapshot; what would run may not.
   */
  const locateCommand = (
    actions: readonly ProjectToolbarAction[],
    request: { actionIndex: number; actionId?: string; digest: string },
  ): { action: ProjectToolbarAction; index: number } | null => {
    const matches = (action: ProjectToolbarAction | undefined): action is ProjectToolbarAction =>
      !!action && action.id === request.actionId && commandDigest(action) === request.digest;
    const clicked = actions[request.actionIndex];
    if (matches(clicked)) return { action: clicked, index: request.actionIndex };
    const index = actions.findIndex(matches);
    const action = actions[index];
    return action ? { action, index } : null;
  };
  const withProjectTrust = (
    scope: ProjectScope,
    snapshot: Awaited<ReturnType<ProjectManager['projectSettings']>>,
  ): ProjectSettingsSnapshot => {
    const digests = commandTrust.observe(scope.root, snapshot);
    return {
      ...snapshot,
      commandTrust: digests.map(digest => ({ digest, remembered: commandTrust.has(scope.root, digest) })),
      trustAvailable: commandTrust.available,
    };
  };

  // ── project ────────────────────────────────────────────────────────

  ipcMain.handle(
    CHANNELS.PROJECT_OPEN,
    (event, payload: { root: string } & ProjectScopedPayload): Promise<ProjectOpenResult> => {
      const ctx = requireContext(event);
      return enqueueProjectSwitch(
        ctx,
        payload,
        (scope) => {
          settingsManager.recordRecentProject(scope.root);
          persistOpenRoots(settingsManager);
        },
        async (scope) => withProjectTrust(scope, await ctx.projectManager.projectSettings()),
        () => { requireContext(event); },
      );
    },
  );

  ipcMain.handle(CHANNELS.PROJECT_RECENT_LIST, async (): Promise<RecentProject[]> => {
    const roots = settingsManager.get().project.recentRoots;
    return Promise.all(
      roots.map(async (path): Promise<RecentProject> => {
        let exists = false;
        try {
          exists = (await stat(path)).isDirectory();
        } catch {
          // Keep stale history visible so the user can understand and remove it.
        }
        return { path, name: basename(path) || path, exists };
      }),
    );
  });

  ipcMain.handle(
    CHANNELS.PROJECT_RECENT_REMOVE,
    (_event, payload: { path: string }): { removed: true } => {
      if (!payload || typeof payload.path !== 'string' || payload.path.trim() === '') {
        throw new Error('[project:recent-remove] path must be a non-empty string');
      }
      settingsManager.removeRecentProject(payload.path);
      return { removed: true };
    },
  );

  ipcMain.handle(
    CHANNELS.PROJECT_SCAN,
    (
      event,
      payload: ProjectScopedPayload & { force?: boolean; reason?: ScanReason },
    ): Promise<IrisScanResult> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.PROJECT_SCAN);
      return ctx.projectManager.scan({
        force: payload?.force === true,
        reason: typeof payload?.reason === 'string' ? payload.reason : 'command',
      });
    },
  );

  ipcMain.handle(CHANNELS.PROJECT_INIT, async (event, payload: ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.PROJECT_INIT);
    return ctx.projectManager.initIris();
  });

  ipcMain.handle(
    CHANNELS.WORKSPACE_CREATE,
    (
      event,
      payload: { name: string } & ProjectScopedPayload,
    ) => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.WORKSPACE_CREATE);
      return ctx.projectManager.createWorkspace(payload);
    },
  );

  // Multi-window: which project THIS window is bound to (renderer asks at boot).
  ipcMain.handle(CHANNELS.WINDOW_BOOTSTRAP, (event): WindowBootstrapState => {
    const ctx = contextForWebContents(event.sender);
    return {
      requestedRoot: ctx?.projectRoot ?? null,
      activeScope: ctx?.projectScope ?? null,
    };
  });

  // ── context-injection adapter (focus-context script + CLI hooks) ────

  ipcMain.handle(CHANNELS.AGENT_INJECTION_STATE, () => injectionState());

  ipcMain.handle(CHANNELS.AGENT_INSTALL_FOCUS_SCRIPT, () => installFocusScript());

  ipcMain.handle(CHANNELS.AGENT_INSTALL_HOOK, (_event, payload: { cliId: string }) =>
    installHook(payload.cliId),
  );

  ipcMain.handle(CHANNELS.AGENT_REMOVE_HOOK, (_event, payload: { cliId: string }) =>
    removeHook(payload.cliId),
  );

  // ── prompt governance (issue: iris软件提示词治理) ─────────────────────

  ipcMain.handle(CHANNELS.SOFTWARE_PROMPT_STATE, (event, payload: ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.SOFTWARE_PROMPT_STATE);
    return ctx.projectManager.softwarePromptState();
  });

  ipcMain.handle(CHANNELS.SOFTWARE_PROMPT_PREVIEW, (event, payload: ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.SOFTWARE_PROMPT_PREVIEW);
    return ctx.projectManager.contextPreview();
  });

  ipcMain.handle(
    CHANNELS.SOFTWARE_PROMPT_SYNC_ENTRY,
    (event, payload: { path: string; allowDowngrade?: boolean } & ProjectScopedPayload) => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.SOFTWARE_PROMPT_SYNC_ENTRY);
      return ctx.projectManager.syncSoftwareEntry(payload.path, {
        allowDowngrade: payload.allowDowngrade === true,
      });
    },
  );

  ipcMain.handle(
    CHANNELS.GUIDE_PROTOCOL_RESTORE,
    (event, payload: { id: string; expectedRevision: string } & ProjectScopedPayload) => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.GUIDE_PROTOCOL_RESTORE);
      return ctx.projectManager.restoreGuideProtocol(payload.id, payload.expectedRevision);
    },
  );

  ipcMain.handle(CHANNELS.PROMPT_SYNC_ALL, (event, payload: ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.PROMPT_SYNC_ALL);
    return ctx.projectManager.syncAllPromptEntries();
  });

  ipcMain.handle(
    CHANNELS.PROMPT_ENTRY_ADD,
    async (
      event,
      payload: { path: string; expectedRevision: string } & ProjectScopedPayload,
    ): Promise<ProjectPromptUpdateResult> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.PROMPT_ENTRY_ADD);
      const result = await ctx.projectManager.addPromptEntry(payload.path, payload.expectedRevision);
      return { ...result, snapshot: withProjectTrust(scope, result.snapshot) };
    },
  );

  ipcMain.handle(
    CHANNELS.PROMPT_ENTRY_REMOVE,
    async (
      event,
      payload: { path: string; expectedRevision: string } & ProjectScopedPayload,
    ): Promise<ProjectPromptUpdateResult> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.PROMPT_ENTRY_REMOVE);
      const result = await ctx.projectManager.removePromptEntry(payload.path, payload.expectedRevision);
      return { ...result, snapshot: withProjectTrust(scope, result.snapshot) };
    },
  );

  ipcMain.handle(
    CHANNELS.PROJECT_PROMPT_SYNC,
    async (
      event,
      payload: { text: string; expectedRevision: string } & ProjectScopedPayload,
    ): Promise<ProjectPromptUpdateResult> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.PROJECT_PROMPT_SYNC);
      const result = await ctx.projectManager.syncProjectPrompt(
        payload.text,
        payload.expectedRevision,
      );
      return { ...result, snapshot: withProjectTrust(scope, result.snapshot) };
    },
  );

  ipcMain.handle(
    CHANNELS.PROJECT_PROMPT_RESTORE_ENTRY,
    (event, payload: { path: string } & ProjectScopedPayload) => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.PROJECT_PROMPT_RESTORE_ENTRY);
      return ctx.projectManager.restoreProjectPromptEntry(payload.path);
    },
  );

  ipcMain.handle(
    CHANNELS.PROJECT_SETTINGS_GET,
    async (event, payload: ProjectScopedPayload): Promise<ProjectSettingsSnapshot> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.PROJECT_SETTINGS_GET);
      return withProjectTrust(scope, await ctx.projectManager.projectSettings());
    },
  );

  ipcMain.handle(
    CHANNELS.PROJECT_SETTINGS_UPDATE_TOOLBAR,
    async (
      event,
      payload: {
        actions: ProjectToolbarAction[];
        expectedRevision: string;
      } & ProjectScopedPayload,
    ): Promise<ProjectSettingsSnapshot> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.PROJECT_SETTINGS_UPDATE_TOOLBAR);
      const snapshot = await ctx.projectManager.updateProjectToolbar(
        payload.actions,
        payload.expectedRevision,
      );
      return withProjectTrust(scope, snapshot);
    },
  );

  /** The managed run a restart would stop: only a live session of this command in this window. */
  const liveCommandSession = (ctx: WindowContext, root: string, action: ProjectToolbarAction) => {
    if (effectiveRepeat(action) !== 'restart' || !action.id) return undefined;
    const session = ctx.terminalSessionManager.commandSession(root, action.id);
    return session && session.state !== 'exited' ? session : undefined;
  };

  ipcMain.handle(
    CHANNELS.PROJECT_COMMAND_PREPARE,
    async (
      event,
      payload: {
        actionIndex: number;
        actionId?: string;
        digest: string;
        previousSessionId?: string | null;
      } & ProjectScopedPayload,
    ): Promise<ProjectCommandConfirmation> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.PROJECT_COMMAND_PREPARE);
      const snapshot = await ctx.projectManager.projectSettings();
      requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.PROJECT_COMMAND_PREPARE);
      commandTrust.observe(scope.root, snapshot);
      if (snapshot.error) throw new Error(`[${CHANNELS.PROJECT_COMMAND_PREPARE}] ${snapshot.error}`);
      const located = locateCommand(snapshot.settings.toolbar.actions, payload);
      if (!located) throw new Error(mainT('projectSettings.runChanged'));
      const { action } = located;
      const now = Date.now();
      // Abandoned dialogs leave nothing usable behind for long, and never pile up.
      for (const [token, entry] of confirmations) {
        if (entry.expires < now) confirmations.delete(token);
      }
      while (confirmations.size >= 32) confirmations.delete(confirmations.keys().next().value!);
      const token = randomUUID();
      confirmations.set(token, {
        ctx, epoch: ctx.rendererEpoch, root: scope.root, generation: scope.generation,
        digest: payload.digest, actionId: action.id, previous: payload.previousSessionId,
        trustRevision: commandTrust.revision(scope.root), expires: now + 10 * 60_000,
      });
      return {
        token,
        description: action.description,
        command: action.command,
        cwd: scope.root,
        terminal: action.terminal,
        repeat: effectiveRepeat(action),
        stops: liveCommandSession(ctx, scope.root, action)?.toolbarCommand?.command ?? null,
        canRemember: commandTrust.available,
      };
    },
  );

  ipcMain.handle(
    CHANNELS.PROJECT_COMMAND_RUN,
    async (
      event,
      payload: {
        actionIndex: number;
        actionId?: string;
        previousSessionId?: string | null;
        digest: string;
        token?: string;
        remember?: boolean;
        cols: number;
        rows: number;
      } & ProjectScopedPayload,
    ): Promise<ProjectCommandRunResult> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.PROJECT_COMMAND_RUN);
      if (!Number.isInteger(payload.actionIndex) || payload.actionIndex < 0) {
        throw new Error(`[${CHANNELS.PROJECT_COMMAND_RUN}] invalid action index`);
      }
      // A confirmation answers one request; cancelling, failing or timing out spends it too.
      const confirmation = typeof payload.token === 'string' ? confirmations.get(payload.token) : undefined;
      if (typeof payload.token === 'string') confirmations.delete(payload.token);
      // Leave a margin for the renderer's 15s dispatch timeout.
      const deadline = Date.now() + 14_000;
      const snapshot = await ctx.projectManager.projectSettings();
      requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.PROJECT_COMMAND_RUN);
      commandTrust.observe(scope.root, snapshot);
      if (snapshot.error) throw new Error(`[${CHANNELS.PROJECT_COMMAND_RUN}] ${snapshot.error}`);
      const located = locateCommand(snapshot.settings.toolbar.actions, payload);
      if (!located) throw new Error(mainT('projectSettings.runChanged'));
      const { action } = located;
      const digest = payload.digest;

      // Replacing a run that was started from a different command is its own
      // decision, even when the new command is already remembered.
      const replaced = liveCommandSession(ctx, scope.root, action);
      const remembered = commandTrust.has(scope.root, digest) &&
        (!replaced || replaced.toolbarCommand?.command === action.command);
      const confirmed = !!confirmation && confirmation.ctx === ctx &&
        confirmation.epoch === ctx.rendererEpoch && confirmation.root === scope.root &&
        confirmation.generation === scope.generation && confirmation.digest === digest &&
        confirmation.actionId === action.id && confirmation.previous === payload.previousSessionId &&
        confirmation.expires >= Date.now() &&
        confirmation.trustRevision === commandTrust.revision(scope.root);
      if (!remembered && !confirmed) throw new Error(mainT('projectSettings.confirmRequired'));
      const trustRevision = confirmation?.trustRevision ?? commandTrust.revision(scope.root);

      const verify = async (): Promise<void> => {
        const latest = await ctx.projectManager.projectSettings();
        requireContext(event);
        requireProjectScope(ctx, payload, CHANNELS.PROJECT_COMMAND_RUN);
        commandTrust.observe(scope.root, latest);
        // Unrelated edits to the file are fine; the command must still be there
        // unchanged, and its authorization must not have been revoked meanwhile.
        if (latest.error || Date.now() > deadline ||
            !locateCommand(latest.settings.toolbar.actions, payload) ||
            commandTrust.revision(scope.root) !== trustRevision ||
            (!confirmed && !commandTrust.has(scope.root, digest))) {
          throw new Error(mainT('projectSettings.runChanged'));
        }
      };
      /** Runs only after the terminal exists: a refused or failed launch remembers nothing. */
      const started = async <T extends ProjectCommandRunResult>(result: T): Promise<T> => {
        if (!confirmed || payload.remember !== true) return result;
        try {
          if (await commandTrust.remember(scope.root, digest, trustRevision)) return result;
        } catch (err) {
          logger.warn('CommandTrust', 'the command started but its authorization was not saved', err);
        }
        return { ...result, rememberFailed: true };
      };
      // Pick up Path changes made since Iris started (e.g. a CLI installer).
      await childEnvironment.refresh();
      await verify();
      if (action.terminal === 'iris') {
        const input = {
          actionIndex: located.index,
          actionId: action.id,
          description: action.description,
          command: action.command,
          projectRoot: scope.root,
          projectGeneration: scope.generation,
          cols: payload.cols,
          rows: payload.rows,
        };
        const manager = ctx.terminalSessionManager;
        if (action.onRepeat !== 'restart') return started({ kind: 'iris', session: manager.createCommandSession(input) });
        const id = action.id;
        const previous = payload.previousSessionId;
        if (previous === undefined) throw new Error(mainT('projectSettings.runChanged'));
        const key = JSON.stringify([scope.root, id]);
        const pending = restarts.get(key);
        if ((pending && pending.ctx !== ctx) ||
            allContexts().some(other => other !== ctx && other.terminalSessionManager.commandSession(scope.root, id))) {
          throw new Error(mainT('projectSettings.otherWindow'));
        }
        if (pending) {
          if (pending.epoch !== ctx.rendererEpoch || pending.generation !== scope.generation ||
              pending.digest !== digest || pending.previous !== previous) {
            throw new Error(mainT('projectSettings.runChanged'));
          }
          return { kind: 'iris', session: await pending.run };
        }
        const run = manager.restartCommandSession(input, previous, verify);
        restarts.set(key, { ctx, epoch: ctx.rendererEpoch, generation: scope.generation, digest, previous, run });
        try {
          return await started({ kind: 'iris', session: await run });
        } finally {
          restarts.delete(key);
        }
      }
      const pid = await createPlatformServices().systemTerminal.launch(
        action.command,
        scope.root,
        childEnvironment.resolve(process.env),
      );
      return started({ kind: 'system', pid });
    },
  );

  ipcMain.handle(
    CHANNELS.PROJECT_COMMAND_TRUST_REVOKE,
    async (event, payload: { digest?: string } & ProjectScopedPayload): Promise<ProjectSettingsSnapshot> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.PROJECT_COMMAND_TRUST_REVOKE);
      if (payload.digest !== undefined && typeof payload.digest !== 'string') {
        throw new Error(`[${CHANNELS.PROJECT_COMMAND_TRUST_REVOKE}] invalid digest`);
      }
      try {
        await commandTrust.revoke(scope.root, payload.digest);
      } catch (err) {
        logger.warn('CommandTrust', 'revocation was not written to disk', err);
        throw new Error(mainT('projectSettings.revokeNotSaved'));
      }
      requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.PROJECT_COMMAND_TRUST_REVOKE);
      return withProjectTrust(scope, await ctx.projectManager.projectSettings());
    },
  );

  // An inaccessible store is different from a machine with no remembered commands.
  ipcMain.handle(CHANNELS.COMMAND_TRUST_LIST, (): CommandTrustProject[] | null =>
    commandTrust.available ? commandTrust.projects() : null);

  ipcMain.handle(
    CHANNELS.COMMAND_TRUST_CLEAR,
    async (_event, payload: { root: string }): Promise<CommandTrustProject[]> => {
      if (typeof payload?.root !== 'string') throw new Error(`[${CHANNELS.COMMAND_TRUST_CLEAR}] invalid root`);
      try {
        await commandTrust.revoke(payload.root);
      } catch (err) {
        logger.warn('CommandTrust', 'revocation was not written to disk', err);
        throw new Error(mainT('projectSettings.revokeNotSaved'));
      }
      return commandTrust.projects();
    },
  );

  ipcMain.handle(CHANNELS.SHELL_REVEAL, (event, payload: { path: string }): void => {
    // Relative paths are project-root-relative (doc rows pass them as-is);
    // absolute paths (machine layer) pass through untouched.
    let target = payload.path;
    if (!isAbsolute(target)) {
      const scope = requireProjectScope(
        requireContext(event),
        payload as typeof payload & ProjectScopedPayload,
        CHANNELS.SHELL_REVEAL,
      );
      target = resolveProjectItemPath(scope, target, CHANNELS.SHELL_REVEAL);
    }
    shell.showItemInFolder(target);
  });

  ipcMain.handle(
    CHANNELS.SHELL_OPEN_PATH,
    async (event, payload: { path: string } & ProjectScopedPayload): Promise<void> => {
      const scope = requireProjectScope(
        requireContext(event),
        payload,
        CHANNELS.SHELL_OPEN_PATH,
      );
      const target = resolveProjectItemPath(scope, payload.path, CHANNELS.SHELL_OPEN_PATH);
      const error = await shell.openPath(target);
      if (error) throw new Error(`[${CHANNELS.SHELL_OPEN_PATH}] ${error}`);
    },
  );

  ipcMain.handle(
    CHANNELS.SHELL_OPEN_EXTERNAL_URL,
    async (_event, payload: { url: string }): Promise<void> => {
      await shell.openExternal(externalUrl(payload?.url));
    },
  );

  // ── clipboard (Electron module — bypasses web Permission API) ──────

  ipcMain.handle(CHANNELS.CLIPBOARD_READ_TEXT, (): { text: string } => {
    return { text: clipboard.readText() };
  });

  ipcMain.handle(
    CHANNELS.CLIPBOARD_WRITE_TEXT,
    (_event, payload: { text: string }): { ok: boolean } => {
      clipboard.writeText(payload.text);
      return { ok: true };
    },
  );

  // ── window chrome (frameless title bar) ────────────────────────────

  const senderWindow = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null =>
    BrowserWindow.fromWebContents(event.sender);

  ipcMain.handle(CHANNELS.WINDOW_MINIMIZE, (event): void => {
    senderWindow(event)?.minimize();
  });

  ipcMain.handle(CHANNELS.WINDOW_MAXIMIZE_TOGGLE, (event): void => {
    const win = senderWindow(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  ipcMain.handle(CHANNELS.WINDOW_CLOSE, (event): void => {
    senderWindow(event)?.close();
  });

  ipcMain.handle(
    CHANNELS.WINDOW_IS_MAXIMIZED,
    (event): boolean => senderWindow(event)?.isMaximized() ?? false,
  );

  ipcMain.handle(
    CHANNELS.WINDOW_EDIT_ACTION,
    (event, payload: { action: WindowEditAction }): void => {
      const wc = senderWindow(event)?.webContents;
      if (!wc) return;
      // Whitelist dispatch — never call arbitrary method names off the wire.
      if (payload.action === 'cut') wc.cut();
      else if (payload.action === 'copy') wc.copy();
      else if (payload.action === 'paste') wc.paste();
      else if (payload.action === 'selectAll') wc.selectAll();
    },
  );

  ipcMain.handle(
    CHANNELS.PROJECT_RAW_TREE,
    (event, payload: ProjectScopedPayload): Promise<RawTreeNode | null> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.PROJECT_RAW_TREE);
      return ctx.projectManager.rawTree();
    },
  );

  ipcMain.handle(
    CHANNELS.GIT_STATUS,
    (event, payload: ProjectScopedPayload): Promise<GitSnapshot> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.GIT_STATUS);
      return ctx.gitManager.status();
    },
  );
  ipcMain.handle(
    CHANNELS.GIT_REFRESH,
    (event, payload: ProjectScopedPayload): Promise<GitSnapshot> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.GIT_REFRESH);
      return ctx.gitManager.status();
    },
  );
  ipcMain.handle(CHANNELS.GIT_STAGE, async (event, payload: { paths: string[] } & ProjectScopedPayload): Promise<GitSnapshot> => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.GIT_STAGE);
    const git = ctx.gitManager;
    await git.stage(payload.paths);
    return git.status();
  });
  ipcMain.handle(CHANNELS.GIT_UNSTAGE, async (event, payload: { paths: string[] } & ProjectScopedPayload): Promise<GitSnapshot> => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.GIT_UNSTAGE);
    const git = ctx.gitManager;
    await git.unstage(payload.paths);
    return git.status();
  });
  ipcMain.handle(CHANNELS.GIT_COMMIT, async (event, payload: { message: string } & ProjectScopedPayload): Promise<GitSnapshot> => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.GIT_COMMIT);
    const git = ctx.gitManager;
    await git.commit(payload.message);
    return git.status();
  });
  ipcMain.handle(CHANNELS.GIT_SWITCH_BRANCH, async (event, payload: { branch: string } & ProjectScopedPayload): Promise<GitSnapshot> => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.GIT_SWITCH_BRANCH);
    const git = ctx.gitManager;
    await git.switchBranch(payload.branch);
    return git.status();
  });

  ipcMain.handle(
    CHANNELS.DOC_READ,
    (event, payload: { path: string } & ProjectScopedPayload): Promise<DocContent> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.DOC_READ);
      return ctx.projectManager.readDoc(payload.path);
    },
  );

  ipcMain.handle(
    CHANNELS.DOC_WRITE,
    (
      event,
      payload: {
        path: string;
        content: string;
        expectedContent: string | null;
      } & ProjectScopedPayload,
    ): Promise<{ path: string }> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.DOC_WRITE);
      return ctx.projectManager.writeDoc(payload.path, payload.content, payload.expectedContent);
    },
  );

  ipcMain.handle(
    CHANNELS.DOC_CREATE,
    (
      event,
      payload: {
        workspacePath: string;
        type: import('@shared/types').DocType;
        title: string;
        locale?: import('@shared/types').AppLocale;
        format?: import('@shared/html-doc').DocFormat;
        sectionPath?: string;
      } & ProjectScopedPayload,
    ): Promise<{ path: string }> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.DOC_CREATE);
      return ctx.projectManager.createDoc(payload);
    },
  );

  ipcMain.handle(
    CHANNELS.DOC_DELETE,
    (
      event,
      payload: { path: string } & ProjectScopedPayload,
    ): Promise<{ path: string; assetCount: number }> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.DOC_DELETE);
      return ctx.projectManager.deleteDoc(payload.path, (path) => shell.trashItem(path));
    },
  );

  ipcMain.handle(CHANNELS.STRUCTURE_PREVIEW, async (event,
    payload: ProjectScopedPayload & { request: import('@shared/filename-maintenance').StructureChange }) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.STRUCTURE_PREVIEW);
    const preview = await ctx.projectManager.previewStructure(payload.request);
    requireProjectScope(ctx, payload, CHANNELS.STRUCTURE_PREVIEW);
    return preview;
  });

  // Send a prepare event before the first unlink. A peer guards the old
  // paths from watcher deletion and vetoes the operation if a draft is dirty.
  const pendingMoves = new Map<string, (ctx: WindowContext, ready: boolean) => void>();
  ipcMain.handle(CHANNELS.STRUCTURE_READY, (event, payload: ProjectScopedPayload & { id: string; ready: boolean }) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.STRUCTURE_READY);
    pendingMoves.get(payload.id)?.(ctx, payload.ready === true);
  });

  async function commitMove<T extends import('@shared/types').DocMoveResult>(
    ctx: WindowContext, scope: ProjectScope, paths: () => Promise<string[]> | string[], apply: () => Promise<T>,
  ): Promise<T> {
    const peers = allContexts().filter(peer => peer !== ctx && peer.projectScope?.root === scope.root && !peer.closing)
      .map(peer => ({ peer, scope: peer.projectScope!, epoch: peer.rendererEpoch, id: randomUUID() }));
    let result: T | undefined;
    try {
      if (peers.length) {
        const affected = await paths();
        const ready = await Promise.all(peers.map(({ peer, scope, epoch, id }) => new Promise<boolean>(resolve => {
          const timer = setTimeout(() => finish(false), 5000);
          function finish(ok: boolean): void {
            clearTimeout(timer);
            pendingMoves.delete(id);
            resolve(ok);
          }
          pendingMoves.set(id, (sender, ok) => {
            if (sender === peer && sender.rendererEpoch === epoch && sameScope(sender.projectScope, scope)) finish(ok);
          });
          if (!sendToWindow(peer.win, EVENTS.STRUCTURE_CHANGE, {
            id, scope, phase: 'prepare', paths: affected,
          } satisfies import('@shared/types').StructureChangeEvent)) finish(false);
        })));
        if (!ready.every(Boolean)) throw new AppError('project', 'WriteConflict', mainT('maintenance.peerBusy'));
        requireProjectScope(ctx, { expectedScope: scope }, CHANNELS.STRUCTURE_PREVIEW);
      }
      result = await apply();
      for (const window of allContexts()) {
        if (window.projectScope?.root === scope.root) window.terminalSessionManager.retargetDocuments(result.moves, window.projectScope);
      }
      return result;
    } finally {
      for (const { peer, scope, id, epoch } of peers) {
        if (peer.rendererEpoch !== epoch || !sameScope(peer.projectScope, scope)) continue;
        sendToWindow(peer.win, EVENTS.STRUCTURE_CHANGE, result
          ? { id, scope, phase: 'success', moves: result.moves }
          : { id, scope, phase: 'failure' });
      }
    }
  }

  ipcMain.handle(
    CHANNELS.DOC_MOVE,
    async (
      event,
      payload: { path: string; sectionPath: string; targetWorkspace?: string; previewId: string } & ProjectScopedPayload,
    ): Promise<import('@shared/types').DocMoveResult> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.DOC_MOVE);
      if (!payload.previewId) throw new Error('Refresh the move preview');
      return commitMove(ctx, scope, () => ctx.projectManager.pendingStructurePaths(payload.previewId),
        () => ctx.projectManager.moveDoc(payload));
    },
  );

  async function filenameSessionPaths(root: string): Promise<Set<string>> {
    const paths = new Set<string>();
    for (const window of allContexts()) {
      const scope = window.projectScope;
      if (!scope || scope.root !== root) continue;
      for (const session of sessionsForScope(window, scope)) {
        if (session.docPath && session.state !== 'exited') paths.add(session.docPath);
      }
      for (const path of await window.agentSessionManager.openDocumentPaths(scope)) paths.add(path);
    }
    return paths;
  }

  ipcMain.handle(CHANNELS.FILENAMES_PREVIEW, async (event, payload: ProjectScopedPayload & { id?: string; selected?: string[] }) => {
    const ctx = requireContext(event);
    const scope = requireProjectScope(ctx, payload, CHANNELS.FILENAMES_PREVIEW);
    if (payload.id && payload.selected) {
      const preview = await ctx.projectManager.previewFilenameSelection(payload.id, payload.selected);
      requireProjectScope(ctx, payload, CHANNELS.FILENAMES_PREVIEW);
      return preview;
    }
    const live = await filenameSessionPaths(scope.root);
    requireProjectScope(ctx, payload, CHANNELS.FILENAMES_PREVIEW);
    const preview = await ctx.projectManager.previewFilenames(live);
    const git = await ctx.gitManager.status();
    requireProjectScope(ctx, payload, CHANNELS.FILENAMES_PREVIEW);
    preview.git = !git.available || git.stale ? 'unavailable'
      : Object.values(git.groups).some((group) => group.length > 0) ? 'dirty' : 'clean';
    return preview;
  });

  ipcMain.handle(CHANNELS.FILENAMES_APPLY, async (event, payload: ProjectScopedPayload & { id: string; selected: string[] }) => {
    const ctx = requireContext(event);
    const scope = requireProjectScope(ctx, payload, CHANNELS.FILENAMES_APPLY);
    const live = await filenameSessionPaths(scope.root);
    requireProjectScope(ctx, payload, CHANNELS.FILENAMES_APPLY);
    return commitMove(ctx, scope, async () => {
      const preview = await ctx.projectManager.previewFilenameSelection(payload.id, payload.selected);
      return [...new Set([...payload.selected, ...preview.files.map(file => file.from)])];
    }, () => ctx.projectManager.applyFilenames(payload.id, payload.selected, live));
  });

  ipcMain.handle(
    CHANNELS.SECTION_CREATE,
    (
      event,
      payload: {
        workspacePath: string;
        type: import('@shared/types').DocType;
        sectionPath: string;
      } & ProjectScopedPayload,
    ): Promise<{ sectionPath: string }> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.SECTION_CREATE);
      return ctx.projectManager.createSection(payload);
    },
  );

  ipcMain.handle(
    CHANNELS.SECTION_RENAME,
    async (
      event,
      payload: {
        workspacePath: string;
        type: import('@shared/types').DocType;
        sectionPath: string;
        newName: string;
        previewId: string;
      } & ProjectScopedPayload,
    ): Promise<import('@shared/types').DocMoveResult & { sectionPath: string }> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SECTION_RENAME);
      if (!payload.previewId) throw new Error('Refresh the move preview');
      return commitMove(ctx, scope, () => ctx.projectManager.pendingStructurePaths(payload.previewId),
        () => ctx.projectManager.renameSection(payload));
    },
  );

  ipcMain.handle(
    CHANNELS.SECTION_REORDER,
    async (
      event,
      payload: {
        workspacePath: string;
        type: import('@shared/types').DocType;
        parentPath: string;
        names: string[];
      } & ProjectScopedPayload,
    ): Promise<{ names: string[] }> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.SECTION_REORDER);
      return ctx.projectManager.reorderSections(payload);
    },
  );

  ipcMain.handle(
    CHANNELS.SECTION_DELETE,
    async (
      event,
      payload: {
        workspacePath: string;
        type: import('@shared/types').DocType;
        sectionPath: string;
        mode: import('@shared/types').SectionDeleteMode;
        previewId?: string;
      } & ProjectScopedPayload,
    ): Promise<import('@shared/types').SectionDeleteResult> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SECTION_DELETE);
      if (payload.mode === 'keep-docs' && !payload.previewId) throw new Error('Refresh the move preview');
      const apply = () => ctx.projectManager.deleteSection(payload, (path) => shell.trashItem(path));
      return payload.mode === 'keep-docs'
        ? commitMove(ctx, scope, () => ctx.projectManager.pendingStructurePaths(payload.previewId!), apply)
        : apply();
    },
  );

  ipcMain.handle(CHANNELS.ASSET_FOLDER, (event, payload: import('@shared/types').AssetFolderRequest & ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.ASSET_FOLDER);
    return ctx.projectManager.listAssetFolder(payload);
  });

  ipcMain.handle(CHANNELS.ASSET_IMAGE, (event, payload: import('@shared/types').AssetFolderRequest & ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.ASSET_IMAGE);
    return ctx.projectManager.readAssetImage(payload);
  });

  ipcMain.handle(CHANNELS.ARTIFACT_EDIT, (event, payload: import('@shared/types').ArtifactEdit & ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.ARTIFACT_EDIT);
    return ctx.projectManager.editArtifacts(payload);
  });

  ipcMain.handle(CHANNELS.ASSET_COUNT, (event, payload: { docPath: string } & ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.ASSET_COUNT);
    return ctx.projectManager.countManagedAssets(payload.docPath);
  });

  ipcMain.handle(CHANNELS.ASSET_CREATE_FOLDER, async (event,
    payload: { docPath: string; name: string; importFolder: boolean; folder?: string } & ProjectScopedPayload) => {
    const ctx = requireContext(event);
    requireProjectScope(ctx, payload, CHANNELS.ASSET_CREATE_FOLDER);
    const source = payload.importFolder ? await pickPath(event, { kind: 'directory' }, mainT('editor.importFolder')) : undefined;
    if (source === null) return false;
    requireProjectScope(ctx, payload, CHANNELS.ASSET_CREATE_FOLDER);
    await ctx.projectManager.createAssetFolder(payload.docPath, payload.name, source, payload.folder);
    return true;
  });

  ipcMain.handle(
    CHANNELS.ASSET_LIST,
    (event, payload: { docPath: string } & ProjectScopedPayload): Promise<AssetInventory> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.ASSET_LIST);
      return ctx.projectManager.listAssets(payload.docPath);
    },
  );

  ipcMain.handle(
    CHANNELS.ASSET_IMPORT,
    (event, payload: AssetImportPayload & ProjectScopedPayload): Promise<AssetImportResult> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.ASSET_IMPORT);
      return ctx.projectManager.importAsset(payload);
    },
  );

  ipcMain.handle(
    CHANNELS.ARTIFACT_ADD,
    (event, payload: { docPath: string; targetPath: string } & ProjectScopedPayload) => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.ARTIFACT_ADD);
      return ctx.projectManager.addArtifactPath(payload.docPath, payload.targetPath);
    },
  );

  ipcMain.handle(
    CHANNELS.ARTIFACT_REMOVE,
    async (event, payload: { docPath: string; targetPath: string } & ProjectScopedPayload): Promise<void> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.ARTIFACT_REMOVE);
      await ctx.projectManager.removeArtifactPath(payload.docPath, payload.targetPath);
    },
  );

  ipcMain.handle(
    CHANNELS.ARTIFACT_OPEN,
    async (event, payload: { docPath: string; targetPath: string; childPath?: string } & ProjectScopedPayload): Promise<void> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.ARTIFACT_OPEN);
      const target = await ctx.projectManager.resolveArtifactPath(payload.docPath, payload.targetPath, payload.childPath);
      const error = await shell.openPath(target);
      if (error) throw new Error(`[${CHANNELS.ARTIFACT_OPEN}] ${error}`);
    },
  );

  ipcMain.handle(
    CHANNELS.ARTIFACT_REVEAL,
    async (event, payload: { docPath: string; targetPath: string; childPath?: string } & ProjectScopedPayload): Promise<void> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.ARTIFACT_REVEAL);
      const target = await ctx.projectManager.resolveArtifactPath(payload.docPath, payload.targetPath, payload.childPath);
      shell.showItemInFolder(target);
    },
  );

  ipcMain.handle(
    CHANNELS.QUICK_ACCESS_ADD,
    (event, payload: { workspacePath: string; targetPath: string } & ProjectScopedPayload): Promise<PathListEntry> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.QUICK_ACCESS_ADD);
      return ctx.projectManager.addQuickAccessPath(payload.workspacePath, payload.targetPath);
    },
  );

  ipcMain.handle(
    CHANNELS.QUICK_ACCESS_REMOVE,
    async (event, payload: QuickAccessIdentity & ProjectScopedPayload): Promise<void> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.QUICK_ACCESS_REMOVE);
      await ctx.projectManager.removeQuickAccessPath(payload);
    },
  );

  ipcMain.handle(
    CHANNELS.QUICK_ACCESS_MOVE,
    async (event, payload: QuickAccessMove & ProjectScopedPayload): Promise<void> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.QUICK_ACCESS_MOVE);
      await ctx.projectManager.moveQuickAccessPath(payload);
    },
  );

  ipcMain.handle(
    CHANNELS.QUICK_ACCESS_LIST_DIR,
    (event, payload: QuickAccessChildIdentity & ProjectScopedPayload): Promise<DirectoryListing> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.QUICK_ACCESS_LIST_DIR);
      return ctx.projectManager.listQuickAccessDir(payload);
    },
  );

  // An optional childPath addresses an item inside a directory entry; the
  // manager confines it to that entry before anything is opened.
  ipcMain.handle(
    CHANNELS.QUICK_ACCESS_OPEN,
    async (event, payload: QuickAccessIdentity & { childPath?: string } & ProjectScopedPayload): Promise<void> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.QUICK_ACCESS_OPEN);
      const target = await ctx.projectManager.resolveQuickAccessChild({ ...payload, childPath: payload.childPath ?? '' });
      const error = await shell.openPath(target.absolutePath);
      if (error) throw new Error(`[${CHANNELS.QUICK_ACCESS_OPEN}] ${error}`);
    },
  );

  ipcMain.handle(
    CHANNELS.QUICK_ACCESS_REVEAL,
    async (event, payload: QuickAccessIdentity & { childPath?: string } & ProjectScopedPayload): Promise<void> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.QUICK_ACCESS_REVEAL);
      const childPath = payload.childPath ?? '';
      const target = await ctx.projectManager.resolveQuickAccessChild({ ...payload, childPath });
      if (childPath === '' && target.kind === 'directory') {
        const error = await shell.openPath(target.absolutePath);
        if (error) throw new Error(`[${CHANNELS.QUICK_ACCESS_REVEAL}] ${error}`);
      } else {
        shell.showItemInFolder(target.absolutePath);
      }
    },
  );

  // ── sessions ───────────────────────────────────────────────────────

  ipcMain.handle(
    CHANNELS.SESSION_OPEN,
    async (
      event,
      payload: {
        docPath: string | null;
        workspacePath?: string | null;
        agentId: string;
        cols: number;
        rows: number;
      } & ProjectScopedPayload,
    ): Promise<TerminalSessionInfo> => {
      // Pick up Path changes made since Iris started (e.g. a CLI installer).
      // Never rejects; on failure the last known environment is used.
      await childEnvironment.refresh();
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_OPEN);
      return ctx.terminalSessionManager.createSession({
        docPath: payload.docPath,
        workspacePath: payload.workspacePath ?? null,
        agentId: payload.agentId,
        projectRoot: scope.root,
        projectGeneration: scope.generation,
        cols: payload.cols,
        rows: payload.rows,
      });
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_CLOSE,
    async (event, payload: { sessionId: string } & ProjectScopedPayload) => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_CLOSE);
      requireSessionInScope(ctx, payload.sessionId, scope, CHANNELS.SESSION_CLOSE);
      await ctx.terminalSessionManager.closeSession(payload.sessionId);
      return ctx.terminalSessionManager.lastClosure(payload.sessionId);
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_REANCHOR,
    (
      event,
      payload: {
        sessionId: string;
        docPath: string | null;
        workspacePath?: string | null;
      } & ProjectScopedPayload,
    ): TerminalSessionInfo => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_REANCHOR);
      requireSessionInScope(ctx, payload.sessionId, scope, CHANNELS.SESSION_REANCHOR);
      return ctx.terminalSessionManager.reanchor(
        payload.sessionId,
        payload.docPath,
        payload.workspacePath,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_INPUT,
    (event, payload: { sessionId: string; data: string } & ProjectScopedPayload) => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_INPUT);
      requireSessionInScope(ctx, payload.sessionId, scope, CHANNELS.SESSION_INPUT);
      const result = ctx.terminalSessionManager.sendInput(payload.sessionId, payload.data);
      if (!result.accepted) {
        if (result.reason === 'session-closing') throw new AppError('session', 'SessionClosing', 'Terminal session is closing');
        const exited = result.reason === 'pty-exited';
        throw new AppError('session', exited ? 'SessionExited' : 'SessionInputRejected',
          exited ? mainT('errors.sessionExited') : `[session:input] ${result.reason}`, {
          details: { reason: result.reason, sessionId: payload.sessionId, windowId: ctx.win.id, scope },
        });
      }
      return result;
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_RESIZE,
    (
      event,
      payload: { sessionId: string; cols: number; rows: number } & ProjectScopedPayload,
    ) => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_RESIZE);
      requireSessionInScope(ctx, payload.sessionId, scope, CHANNELS.SESSION_RESIZE);
      const result = ctx.terminalSessionManager.resize(payload.sessionId, payload.cols, payload.rows);
      if (!result.accepted) {
        if (result.reason === 'session-closing') throw new AppError('session', 'SessionClosing', 'Terminal session is closing');
        const exited = result.reason === 'pty-exited';
        throw new AppError('session', exited ? 'SessionExited' : 'SessionResizeRejected',
          exited ? mainT('errors.sessionExited') : `[session:resize] ${result.reason}`, {
          details: { reason: result.reason, sessionId: payload.sessionId, windowId: ctx.win.id, scope },
        });
      }
      return result;
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_OUTPUT_ATTACH,
    (
      event,
      payload: { sessionId: string; attachmentId: string } & ProjectScopedPayload,
    ) => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_OUTPUT_ATTACH);
      requireSessionInScope(ctx, payload.sessionId, scope, CHANNELS.SESSION_OUTPUT_ATTACH);
      if (ctx.outputAttachment) {
        ctx.terminalSessionManager.detachOutput(ctx.outputAttachment.attachmentId);
      }
      ctx.terminalSessionManager.attachOutput(payload.sessionId, payload.attachmentId);
      ctx.outputAttachment = {
        sessionId: payload.sessionId,
        attachmentId: payload.attachmentId,
        scope,
      };
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_OUTPUT_DETACH,
    (event, payload: { attachmentId: string }) => {
      const ctx = requireContext(event);
      ctx.terminalSessionManager.detachOutput(payload.attachmentId);
      ctx.outputAttachment = detachTerminalOutput(ctx.outputAttachment, payload.attachmentId);
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_OUTPUT_ACK,
    (
      event,
      payload: {
        sessionId: string;
        attachmentId: string;
        seq: number;
      } & ProjectScopedPayload,
    ) => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_OUTPUT_ACK);
      requireSessionInScope(ctx, payload.sessionId, scope, CHANNELS.SESSION_OUTPUT_ACK);
      ctx.terminalSessionManager.acknowledgeOutput(
        payload.sessionId,
        payload.attachmentId,
        payload.seq,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.DOC_IMAGE_READ,
    (event, payload: { docPath: string; source: string } & ProjectScopedPayload) => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.DOC_IMAGE_READ);
      return ctx.projectManager.readDocImage(payload.docPath, payload.source);
    },
  );

  ipcMain.handle(
    CHANNELS.DOC_PREVIEW_BASE,
    (event, payload: ProjectScopedPayload): { baseUrl: string } => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.DOC_PREVIEW_BASE);
      const baseUrl = grantHtmlPreview(ctx, scope, () =>
        ctx.closing || ctx.projectSwitching ? null : ctx.projectScope,
      );
      return { baseUrl };
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_LIST,
    (event, payload: ProjectScopedPayload): SessionListSnapshot => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_LIST);
      return { scope, revision: ctx.terminalSessionManager.projectionRevision, sessions: sessionsForScope(ctx, scope) };
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_OPEN,
    (
      event,
      payload: {
        anchor: { kind: 'document'; path: string } | { kind: 'workspace'; path: string };
      } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_OPEN);
      return ctx.agentSessionManager.createSession({ anchor: payload.anchor, scope });
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_SEND,
    (
      event,
      payload: {
        sessionId: string;
        message: string;
        /**
         * Images the request carries, as `{ name, dataBase64 }` only. Main
         * sniffs the MIME type and size from the bytes, so nothing the
         * renderer claims about an upload is trusted.
         */
        attachments?: unknown;
        commandId?: string;
        expectedRevision?: number;
      } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_SEND);
      return ctx.agentSessionManager.send(
        scope,
        payload.sessionId,
        payload.message,
        {
          ...(payload.commandId ? { commandId: payload.commandId } : {}),
          ...(payload.expectedRevision === undefined
            ? {}
            : { expectedRevision: payload.expectedRevision }),
        },
        readAttachmentUploads(payload.attachments),
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_STOP,
    (
      event,
      payload: {
        sessionId: string;
        commandId?: string;
        expectedRevision?: number;
        expectedIntentId?: string;
      } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_STOP);
      return ctx.agentSessionManager.stop(scope, payload.sessionId, {
        ...(payload.commandId ? { commandId: payload.commandId } : {}),
        ...(payload.expectedRevision === undefined
          ? {}
          : { expectedRevision: payload.expectedRevision }),
        ...(payload.expectedIntentId === undefined ? {} : { expectedIntentId: payload.expectedIntentId }),
      });
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_RETRY,
    (
      event,
      payload: { sessionId: string; commandId?: string; expectedRevision?: number } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_RETRY);
      return ctx.agentSessionManager.retry(scope, payload.sessionId, {
        ...(payload.commandId ? { commandId: payload.commandId } : {}),
        ...(payload.expectedRevision === undefined
          ? {}
          : { expectedRevision: payload.expectedRevision }),
      });
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_REWIND,
    (
      event,
      payload: { sessionId: string; commandId?: string; expectedRevision?: number } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_REWIND);
      return ctx.agentSessionManager.rewind(scope, payload.sessionId, {
        ...(payload.commandId ? { commandId: payload.commandId } : {}),
        ...(payload.expectedRevision === undefined
          ? {}
          : { expectedRevision: payload.expectedRevision }),
      });
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_BRANCH,
    (
      event,
      payload: {
        sessionId: string;
        throughIntentId: string;
        commandId?: string;
        expectedRevision?: number;
      } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_BRANCH);
      return ctx.agentSessionManager.branch(scope, payload.sessionId, payload.throughIntentId, {
        ...(payload.commandId ? { commandId: payload.commandId } : {}),
        ...(payload.expectedRevision === undefined
          ? {}
          : { expectedRevision: payload.expectedRevision }),
      });
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_BRANCH_INPUT,
    (
      event,
      payload: {
        sessionId: string;
        throughIntentId: string;
        commandId?: string;
        expectedRevision?: number;
      } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_BRANCH_INPUT);
      return ctx.agentSessionManager.branchFromInput(scope, payload.sessionId, payload.throughIntentId, {
        ...(payload.commandId ? { commandId: payload.commandId } : {}),
        ...(payload.expectedRevision === undefined
          ? {}
          : { expectedRevision: payload.expectedRevision }),
      });
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_SET_MODEL,
    (
      event,
      payload: {
        sessionId: string;
        provider: string;
        modelId: string;
        commandId?: string;
        expectedRevision?: number;
      } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_SET_MODEL);
      return ctx.agentSessionManager.setModel(
        scope,
        payload.sessionId,
        { provider: payload.provider, modelId: payload.modelId },
        {
          ...(payload.commandId ? { commandId: payload.commandId } : {}),
          ...(payload.expectedRevision === undefined
            ? {}
            : { expectedRevision: payload.expectedRevision }),
        },
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_MODELS,
    (event, payload: { forceRefresh?: boolean } & ProjectScopedPayload): Promise<IrisAgentModelCatalog> => {
      const ctx = requireContext(event);
      requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_MODELS);
      return ctx.agentSessionManager.listModels(payload.forceRefresh === true);
    },
  );

  const prepareProviderConfigurationChange = (): void => {
    for (const ctx of allContexts()) {
      ctx.agentSessionManager.assertProviderConfigurationChangeAllowed();
    }
  };
  const finishProviderConfigurationChange = async (): Promise<void> => {
    await Promise.all(
      allContexts().map((ctx) => ctx.agentSessionManager.reloadProviderConfiguration()),
    );
    for (const window of BrowserWindow.getAllWindows()) {
      sendToWindow(window, EVENTS.IRIS_AGENT_PROVIDERS_CHANGED);
    }
  };

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_PROVIDERS,
    (): Promise<IrisAgentProviderCatalog> => loadIrisProviderCatalog(appDataDir(), irisPiAgentDir()),
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_ADD,
    async (
      _event,
      payload: { name: string; templateId: string; baseUrl: string; apiKey: string },
    ): Promise<IrisAgentProviderCatalog> => {
      prepareProviderConfigurationChange();
      await addIrisAgentProviderProfile(payload, appDataDir());
      await finishProviderConfigurationChange();
      return loadIrisProviderCatalog(appDataDir(), irisPiAgentDir());
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_REMOVE,
    async (
      _event,
      payload: { profileId: string },
    ): Promise<IrisAgentProviderCatalog> => {
      prepareProviderConfigurationChange();
      await removeIrisAgentProviderProfile(payload.profileId, appDataDir());
      await finishProviderConfigurationChange();
      return loadIrisProviderCatalog(appDataDir(), irisPiAgentDir());
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_SET_KEY,
    async (
      _event,
      payload: { profileId: string; apiKey: string },
    ): Promise<IrisAgentProviderCatalog> => {
      prepareProviderConfigurationChange();
      await updateIrisAgentProviderProfileApiKey(payload.profileId, payload.apiKey, appDataDir());
      await finishProviderConfigurationChange();
      return loadIrisProviderCatalog(appDataDir(), irisPiAgentDir());
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_MODELS,
    async (
      _event,
      payload: { profileId: string; models: import('@shared/types').IrisAgentConfiguredModel[] },
    ): Promise<IrisAgentProviderCatalog> => {
      prepareProviderConfigurationChange();
      await updateIrisAgentProviderModels(payload.profileId, payload.models, appDataDir());
      await finishProviderConfigurationChange();
      return loadIrisProviderCatalog(appDataDir(), irisPiAgentDir());
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_PROVIDER_PROFILE_DISCOVER,
    async (_event, payload: { profileId: string }): Promise<IrisAgentProviderCatalog> => {
      prepareProviderConfigurationChange();
      const profileCatalog = await loadIrisProviderCatalog(appDataDir(), irisPiAgentDir());
      const profile = profileCatalog.profiles.find((item) => item.id === payload.profileId);
      if (!profile) throw new Error('Provider profile was not found.');
      const discovered = await loadIrisModelCatalog(irisPiAgentDir(), appDataDir(), true);
      const remoteModels = discovered.models
        .filter((model) => model.provider === `iris-profile-${payload.profileId}`)
      const existingById = new Map((profile.models ?? []).map((model) => [model.modelId, model]));
      const remoteIds = new Set(remoteModels.map((model) => model.modelId));
      const models = [
        ...remoteModels.map((model) => {
          const existing = existingById.get(model.modelId);
          if (existing) return { ...existing };
          const contextWindowTokens = model.contextWindowTokens ?? 128_000;
          const reserveOutputTokens = 16_384;
          return {
            modelId: model.modelId,
            displayName: model.name,
            ...(model.capabilities?.input ? { input: [...model.capabilities.input] } : {}),
            api: model.api === 'anthropic-messages' ? 'anthropic-messages' as const : 'openai-responses' as const,
            contextWindowTokens,
            maxOutputTokens: model.maxOutputTokens ?? reserveOutputTokens,
            reserveOutputTokens,
            keepRecentTokens: 20_000,
            compactTrigger: Math.max(1, contextWindowTokens - reserveOutputTokens),
            customParameters: {},
            enabled: true,
            source: 'discovered' as const,
          };
        }),
        ...(profile.models ?? []).filter((model) => model.source === 'manual' && !remoteIds.has(model.modelId)),
      ];
      if (models.length === 0) throw new Error(discovered.error ?? '供应商目录没有返回模型。');
      await updateIrisAgentProviderModels(payload.profileId, models, appDataDir());
      await finishProviderConfigurationChange();
      return loadIrisProviderCatalog(appDataDir(), irisPiAgentDir());
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_OPEN_CONTEXT,
    async (
      event,
      payload: { sessionId: string; intentId: string } & ProjectScopedPayload,
    ): Promise<void> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_OPEN_CONTEXT);
      const target = await ctx.agentSessionManager.getIntentArtifactPath(
        scope,
        payload.sessionId,
        payload.intentId,
      );
      const error = await shell.openPath(target);
      if (error) throw new Error(`[${CHANNELS.IRIS_AGENT_OPEN_CONTEXT}] ${error}`);
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_ATTACHMENT_READ,
    (
      event,
      payload: { sessionId: string; attachmentId: string } & ProjectScopedPayload,
    ): Promise<IrisAgentAttachmentData> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_ATTACHMENT_READ);
      return ctx.agentSessionManager.readAttachmentData(
        scope,
        payload.sessionId,
        payload.attachmentId,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TERMINAL_REPLAY,
    (
      event,
      payload: { sessionId: string; terminalId: string; cols: number; rows: number; preserveSize?: boolean } & ProjectScopedPayload,
    ): Promise<IrisAgentTerminalReplay> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TERMINAL_REPLAY);
      return ctx.agentSessionManager.replayTerminal(
        scope, payload.sessionId, payload.terminalId, payload.cols, payload.rows, payload.preserveSize,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TERMINAL_ATTACH,
    (
      event,
      payload: { sessionId: string; terminalId: string; attachmentId: string } & ProjectScopedPayload,
    ): boolean => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TERMINAL_ATTACH);
      return ctx.agentSessionManager.attachTerminalOutput(
        scope, payload.sessionId, payload.terminalId, payload.attachmentId,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TERMINAL_DETACH,
    (
      event,
      payload: { sessionId: string; terminalId: string; attachmentId: string } & ProjectScopedPayload,
    ): void => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TERMINAL_DETACH);
      ctx.agentSessionManager.detachTerminalOutput(
        scope, payload.sessionId, payload.terminalId, payload.attachmentId,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TERMINAL_ACK,
    (
      event,
      payload: {
        sessionId: string;
        terminalId: string;
        attachmentId: string;
        seq: number;
      } & ProjectScopedPayload,
    ): void => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TERMINAL_ACK);
      ctx.agentSessionManager.acknowledgeTerminalOutput(
        scope, payload.sessionId, payload.terminalId, payload.attachmentId, payload.seq,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TERMINAL_INPUT,
    (
      event,
      payload: { sessionId: string; terminalId: string; data: string; encoding?: 'binary' } & ProjectScopedPayload,
    ): Promise<void> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TERMINAL_INPUT);
      return ctx.agentSessionManager.writeTerminal(
        scope, payload.sessionId, payload.terminalId,
        payload.encoding === 'binary' ? Buffer.from(payload.data, 'latin1') : payload.data,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TERMINAL_RESIZE,
    (
      event,
      payload: { sessionId: string; terminalId: string; cols: number; rows: number } & ProjectScopedPayload,
    ): Promise<void> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TERMINAL_RESIZE);
      return ctx.agentSessionManager.resizeTerminal(
        scope, payload.sessionId, payload.terminalId, payload.cols, payload.rows,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_SUPERVISION_CONTINUE,
    (
      event,
      payload: { sessionId: string; terminalId: string } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_SUPERVISION_CONTINUE);
      return ctx.agentSessionManager.continueTerminalSupervision(
        scope, payload.sessionId, payload.terminalId,
      );
    },
  );

  type LinkedRequest = ProjectScopedPayload & { documentPaths: string[] };
  async function linkedSessions(ctx: WindowContext, scope: ProjectScope, paths: Set<string>): Promise<DocumentSessionTarget[]> {
    const agents = await ctx.agentSessionManager.documentSessions(scope, paths);
    const terminals = sessionsForScope(ctx, scope).flatMap((session) =>
      session.docPath && paths.has(session.docPath)
        ? [{ kind: 'terminal' as const, id: session.id, label: session.displayName, documentPath: session.docPath }]
        : []);
    return [...terminals, ...agents];
  }

  ipcMain.handle(CHANNELS.DOCUMENT_SESSIONS_LIST, (event, payload: LinkedRequest) => {
    const ctx = requireContext(event);
    const scope = requireProjectScope(ctx, payload, CHANNELS.DOCUMENT_SESSIONS_LIST);
    return linkedSessions(ctx, scope, new Set(payload.documentPaths));
  });

  ipcMain.handle(CHANNELS.DOCUMENT_SESSIONS_CLOSE, async (event, payload: LinkedRequest & {
    confirmed: DocumentSessionTarget[];
  }) => {
    const ctx = requireContext(event);
    const assertCurrent = () => requireProjectScope(requireContext(event), payload, CHANNELS.DOCUMENT_SESSIONS_CLOSE);
    const scope = assertCurrent();
    const paths = new Set(payload.documentPaths);
    const current = await linkedSessions(ctx, scope, paths);
    assertCurrent();
    const confirmed = new Map(payload.confirmed.map(target => [target.id, target]));
    const matchesConfirmation = (target: DocumentSessionTarget): boolean => {
      const original = confirmed.get(target.id);
      return original?.kind === target.kind && original.documentPath === target.documentPath &&
        original.openedRevision === target.openedRevision;
    };
    if (current.some(target => !matchesConfirmation(target))) {
      throw new AppError('session', 'LinkedSessionsChanged', mainT('collection.linkedChanged'));
    }
    const results = await Promise.allSettled(current.map(async target => {
      if (target.kind === 'iris-agent') return ctx.agentSessionManager.archiveLinkedSession(scope, target, assertCurrent);
      const session = ctx.terminalSessionManager.get(target.id);
      if (session?.docPath !== target.documentPath || session.projectRoot !== scope.root ||
          session.projectGeneration !== scope.generation) return false;
      await ctx.terminalSessionManager.closeSession(target.id, 'document-status');
      return true;
    }));
    const closed = current.filter((_target, i) => {
      const result = results[i]!;
      return result.status === 'fulfilled' && result.value;
    });
    const failures = results.flatMap((result, i) =>
      result.status === 'rejected' ? [current[i]!.id + ' (' + String(result.reason) + ')'] : []);
    const partialError = (code: string, reason: string) => {
      const summary = mainT('collection.linkedPartial', { count: closed.length, reason });
      return new AppError('session', code, [summary, ...closed.map(describeDocumentSession)].join('\n'), {
        details: { closed },
      });
    };
    if (failures.length) throw partialError('LinkedCloseFailed', failures.join(', '));
    assertCurrent();
    const remaining = await linkedSessions(ctx, scope, paths);
    assertCurrent();
    if (remaining.length) throw partialError('LinkedSessionsChanged', mainT('collection.linkedChanged'));
    return closed;
  });

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_CLOSE,
    (
      event,
      payload: { sessionId: string; commandId?: string; expectedRevision?: number; confirmBusy?: boolean } & ProjectScopedPayload,
    ): Promise<void> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_CLOSE);
      return ctx.agentSessionManager.closeSession(scope, payload.sessionId, {
        ...(payload.commandId ? { commandId: payload.commandId } : {}),
        ...(payload.expectedRevision === undefined
          ? {}
          : { expectedRevision: payload.expectedRevision }),
        ...(payload.confirmBusy === true ? { confirmBusy: true } : {}),
      });
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_LIST,
    (event, payload: ProjectScopedPayload): Promise<IrisAgentListSnapshot> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_LIST);
      return ctx.agentSessionManager.list(scope);
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_HISTORY,
    (
      event,
      payload: { anchor: IrisAgentAnchor } & ProjectScopedPayload,
    ): Promise<IrisAgentHistoryEntry[]> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_HISTORY);
      return ctx.agentSessionManager.history(scope, payload.anchor);
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_REOPEN,
    (
      event,
      payload: { sessionId: string } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_REOPEN);
      return ctx.agentSessionManager.reopen(scope, payload.sessionId);
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_RESTORE,
    (
      event,
      payload: { sessionId: string } & ProjectScopedPayload,
    ): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_RESTORE);
      return ctx.agentSessionManager.restore(scope, payload.sessionId);
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TASK_GET,
    (event, payload: { taskId: string; cursor?: string; maxBytes?: number } & ProjectScopedPayload): Promise<JtpBuiltinResult> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TASK_GET);
      return ctx.agentSessionManager.getTask(scope, payload.taskId, payload.cursor, payload.maxBytes);
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TASK_LIST,
    (event, payload: { scope?: 'active' | 'all'; cursor?: string; limit?: number } & ProjectScopedPayload): Promise<JtpBuiltinResult> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TASK_LIST);
      return ctx.agentSessionManager.listTasks(scope, payload.scope, payload.cursor, payload.limit);
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TASK_LOG,
    (
      event,
      payload: {
        sessionId: string;
        taskId: string;
        cursor?: number;
        maxBytes?: number;
      } & ProjectScopedPayload,
    ): Promise<IrisAgentTaskLog> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TASK_LOG);
      return ctx.agentSessionManager.readTaskLog(
        scope, payload.sessionId, payload.taskId, payload.cursor, payload.maxBytes,
      );
    },
  );

  ipcMain.handle(
    CHANNELS.IRIS_AGENT_TASK_CANCEL,
    (event, payload: { sessionId: string; taskId: string } & ProjectScopedPayload): Promise<IrisAgentSessionInfo> => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.IRIS_AGENT_TASK_CANCEL);
      return ctx.agentSessionManager.cancelTask(scope, payload.sessionId, payload.taskId);
    },
  );

  ipcMain.handle(
    CHANNELS.SESSION_SCROLLBACK,
    (
      event,
      payload: { sessionId: string; attachmentId: string; cols: number; rows: number; preserveSize?: boolean } & ProjectScopedPayload,
    ) => {
      const ctx = requireContext(event);
      const scope = requireProjectScope(ctx, payload, CHANNELS.SESSION_SCROLLBACK);
      requireSessionInScope(ctx, payload.sessionId, scope, CHANNELS.SESSION_SCROLLBACK);
      if (typeof payload.attachmentId !== 'string' || !payload.attachmentId) {
        throw new Error('Terminal replay requires an output attachment');
      }
      return ctx.terminalSessionManager.prepareReplay(
        payload.sessionId,
        payload.cols,
        payload.rows,
        payload.attachmentId,
        payload.preserveSize,
      );
    },
  );

  ipcMain.handle(CHANNELS.DIALOG_PICK_FOLDER, async (event): Promise<string | null> => {
    const parent = senderWindow(event);
    const result = await (parent
      ? dialog.showOpenDialog(parent, { title: mainT('app.openProject'), properties: ['openDirectory'] })
      : dialog.showOpenDialog({ title: mainT('app.openProject'), properties: ['openDirectory'] }));
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0] ?? null;
  });

  const pickPath = async (
    event: Electron.IpcMainInvokeEvent,
    payload: { kind: 'file' | 'directory' },
    title: string,
  ): Promise<string | null> => {
    const parent = senderWindow(event);
    const properties: Array<'openFile' | 'openDirectory'> = payload?.kind === 'directory' ? ['openDirectory'] : ['openFile'];
    const options = { title, properties };
    const result = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0] ?? null;
  };

  ipcMain.handle(
    CHANNELS.DIALOG_PICK_ARTIFACT_PATH,
    (event, payload) => pickPath(event, payload, payload?.repair ? mainT('app.repairArtifact') :
      mainT(payload?.kind === 'directory' ? 'app.addArtifactFolder' : 'app.addArtifactFile')),
  );

  ipcMain.handle(
    CHANNELS.DIALOG_PICK_QUICK_ACCESS_PATH,
    (event, payload) => pickPath(event, payload, mainT(payload?.kind === 'directory' ? 'app.pickFolder' : 'app.pickFile')),
  );

  logger.info('ipc', 'handlers registered');
}

/** Forward manager events to a window. Returns an unsubscribe fn. */
export function wireBroadcasts(
  settingsManager: SettingsManager,
  projectManager: ProjectManager,
  gitManager: GitManager,
  terminalSessionManager: TerminalSessionManager,
  agentSessionManager: IrisAgentSessionManager,
  getProjectScope: () => ProjectScope | null,
  getOutputAttachment: () => TerminalOutputAttachment | null,
  window: BrowserWindow,
  commandTrust: CommandTrustStore,
): () => void {
  type RawHealthChange = {
    domain: HealthDomain;
    state: 'healthy' | 'degraded';
    error?: unknown;
  };
  const send = (channel: string, payload: unknown): void => {
    sendToWindow(window, channel, payload);
  };
  const onSettings = (e: SettingsChangedEvent): void => send(EVENTS.SETTINGS_CHANGED, e);
  const onJtpSettings = (): void => send(EVENTS.IRIS_AGENT_TOOLS_CHANGED, undefined);
  const onIrisChanged = (e: FsIrisChangedEvent): void => {
    const scope = getProjectScope();
    if (!scope || scope.root !== e.projectRoot) return;
    // Keep document-anchored PTYs visible when an external file operation
    // removes their document. The session manager owns the live PTY and must
    // update its projection before the renderer rescans the .iris tree.
    terminalSessionManager.reanchorDeletedDocuments(e.changes, scope);
    send(EVENTS.FS_IRIS_CHANGED, { ...e, projectGeneration: scope.generation });
  };
  const onPromptChanged = (): void => send(EVENTS.PROMPT_CHANGED, undefined);
  const onToolbarChanged = (
    root: string, ids: Set<string>, snapshot: Awaited<ReturnType<ProjectManager['projectSettings']>>,
  ): void => {
    const scope = getProjectScope();
    if (scope?.root !== root) return;
    commandTrust.observe(root, snapshot);
    terminalSessionManager.reconcileCommands(scope, ids);
  };
  const onGitChanged = (): void =>
    send(EVENTS.GIT_CHANGED, { projectScope: getProjectScope() } satisfies GitChangedEvent);
  const onHealthChanged = (event: RawHealthChange): void => {
    const projectScope = getProjectScope();
    const payload: ServiceHealthChangedEvent = {
      domain: event.domain,
      state: event.state,
      projectScope,
    };
    if (event.error !== undefined) {
      const requestId = `service-${randomUUID()}`;
      payload.error = serializeIpcError(
        `service:${event.domain}`,
        event.error,
        { requestId },
        randomUUID(),
      );
    }
    send(EVENTS.SERVICE_HEALTH_CHANGED, payload);
  };
  const onOutput = (e: SessionOutputPayload): void => {
    const attachment = getOutputAttachment();
    if (!shouldForwardTerminalOutput(attachment, e)) return;
    send(EVENTS.SESSION_OUTPUT, e);
  };
  const onCreated = (info: TerminalSessionInfo): void => send(EVENTS.SESSION_CREATED, info);
  const onState = (e: SessionStateChangedPayload): void => send(EVENTS.SESSION_STATE_CHANGED, e);
  const onExited = (e: SessionExitedPayload): void => send(EVENTS.SESSION_EXITED, e);
  const onDestroyed = (e: SessionDestroyedPayload): void => send(EVENTS.SESSION_DESTROYED, e);
  const onAgentChanged = (e: IrisAgentSessionChangedPayload): void =>
    send(EVENTS.IRIS_AGENT_SESSION_CHANGED, e);
  const onAgentPhaseChanged = (e: IrisAgentPhaseChangedPayload): void =>
    send(EVENTS.IRIS_AGENT_PHASE_CHANGED, e);
  const onAgentDestroyed = (e: IrisAgentSessionDestroyedPayload): void =>
    send(EVENTS.IRIS_AGENT_SESSION_DESTROYED, e);
  const onAgentTerminalOutput = (e: IrisAgentTerminalOutputPayload): void =>
    send(EVENTS.IRIS_AGENT_TERMINAL_OUTPUT, e);
  const onJtpEvent = (e: JtpEvent): void => send(EVENTS.IRIS_AGENT_JTP_EVENT, e);
  const onMaximize = (): void => send(EVENTS.WINDOW_MAXIMIZED_CHANGED, { maximized: true });
  const onUnmaximize = (): void => send(EVENTS.WINDOW_MAXIMIZED_CHANGED, { maximized: false });

  window.on('maximize', onMaximize);
  window.on('unmaximize', onUnmaximize);
  settingsManager.on('settingsChanged', onSettings);
  settingsManager.on('settingsChanged', onJtpSettings);
  projectManager.on('irisChanged', onIrisChanged);
  projectManager.on('promptChanged', onPromptChanged);
  projectManager.on('toolbarChanged', onToolbarChanged);
  gitManager.on('changed', onGitChanged);
  gitManager.on('healthChanged', onHealthChanged);
  projectManager.on('healthChanged', onHealthChanged);
  terminalSessionManager.on('sessionCreated', onCreated);
  terminalSessionManager.on('sessionOutput', onOutput);
  terminalSessionManager.on('sessionStateChanged', onState);
  terminalSessionManager.on('sessionExited', onExited);
  terminalSessionManager.on('sessionDestroyed', onDestroyed);
  agentSessionManager.on('sessionChanged', onAgentChanged);
  agentSessionManager.on('phaseChanged', onAgentPhaseChanged);
  agentSessionManager.on('sessionDestroyed', onAgentDestroyed);
  agentSessionManager.on('terminalOutput', onAgentTerminalOutput);
  agentSessionManager.on('jtpEvent', onJtpEvent);
  return () => {
    window.off('maximize', onMaximize);
    window.off('unmaximize', onUnmaximize);
    settingsManager.off('settingsChanged', onSettings);
    settingsManager.off('settingsChanged', onJtpSettings);
    projectManager.off('irisChanged', onIrisChanged);
    projectManager.off('promptChanged', onPromptChanged);
    projectManager.off('toolbarChanged', onToolbarChanged);
    gitManager.off('changed', onGitChanged);
    gitManager.off('healthChanged', onHealthChanged);
    projectManager.off('healthChanged', onHealthChanged);
    terminalSessionManager.off('sessionCreated', onCreated);
  terminalSessionManager.off('sessionOutput', onOutput);
    terminalSessionManager.off('sessionStateChanged', onState);
    terminalSessionManager.off('sessionExited', onExited);
    terminalSessionManager.off('sessionDestroyed', onDestroyed);
    agentSessionManager.off('sessionChanged', onAgentChanged);
    agentSessionManager.off('phaseChanged', onAgentPhaseChanged);
    agentSessionManager.off('sessionDestroyed', onAgentDestroyed);
    agentSessionManager.off('terminalOutput', onAgentTerminalOutput);
    agentSessionManager.off('jtpEvent', onJtpEvent);
  };
}

