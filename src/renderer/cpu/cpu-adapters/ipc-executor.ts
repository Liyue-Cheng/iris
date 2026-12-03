/**
 * The `ipc` executor — Iris's counterpart of cutie's HTTP adapter
 * (technical-design.md 复用 front-cpu / Iris 侧的用法差异).
 *
 * Instructions stay declarative: they declare `executor: 'ipc'` and
 * `config: { channel }`; the payload is forwarded to the main process over
 * the preload bridge. No HTTP client is configured at all — Iris has no
 * backend.
 *
 * Project identity: a project-scoped instruction carries the project it was
 * issued for as `expectedScope`, fixed when it is DISPATCHED (see
 * `stampProjectScope`, applied by the pipeline in cpu/index.ts) or set
 * explicitly by the caller. The executor never fills it in at execution
 * time: an instruction queued behind a project switch would otherwise be
 * re-addressed to the new project, and main could no longer tell that it was
 * meant for the old one.
 */
import type { ExecutorFn, InstructionDefinition } from 'front-cpu';
import { projectScopeState } from '@renderer/stores/project-scope-state';

export interface IpcExecutorConfig {
  channel: string;
  /** Payload must carry `expectedScope` for main-side validation. */
  projectScoped?: boolean;
}

function isPlainPayload(payload: unknown): payload is Record<string, unknown> {
  return payload !== null && typeof payload === 'object' && !Array.isArray(payload);
}

/**
 * Dispatch-time half of the scope contract: give a project-scoped
 * instruction's payload the window's committed project unless the caller
 * already chose one (explicitly passing the scope an action started in is
 * always preferred over this default).
 */
export function stampProjectScope<T>(
  isa: Record<string, InstructionDefinition>,
  type: string,
  payload: T,
): T {
  const config = isa[type]?.config as IpcExecutorConfig | undefined;
  if (!config?.projectScoped) return payload;
  const body = isPlainPayload(payload) ? payload : {};
  if ('expectedScope' in body) return payload;
  return { ...body, expectedScope: projectScopeState.get() } as T;
}

export const ipcExecutor: ExecutorFn = (config, payload, context) => {
  const { channel, projectScoped } = config as IpcExecutorConfig;
  if (typeof channel !== 'string' || !channel) {
    return Promise.reject(
      new Error(`[ipcExecutor] instruction config must declare a non-empty channel`),
    );
  }
  const invokeContext = { correlationId: context.correlationId };
  if (!projectScoped) return window.api.invoke(channel, payload, invokeContext);
  if (!isPlainPayload(payload) || !('expectedScope' in payload)) {
    return Promise.reject(
      new Error(`[ipcExecutor] ${channel}: project-scoped instruction has no expectedScope`),
    );
  }
  return window.api.invoke(channel, payload, invokeContext);
};
