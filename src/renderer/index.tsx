import './lib/preload-api';
import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import { App } from './App';
import { initSettingsStore } from './stores/settings-store';
import { hydrateSessions } from './stores/session-store';
import { hydrateIrisAgentSessions } from './stores/iris-agent-store';
import { editorStore } from './stores/editor-store';
import { wireInterrupts } from './cpu/interrupts';
import { checkBuildConsistency } from './lib/build-check';
import { offerPromptProjectionRepair, openProject } from './lib/project-actions';
import { CHANNELS, EVENTS } from '@shared/protocol';
import type { WindowBootstrapState } from '@shared/types';
import { projectStore } from './stores/project-store';
import { hydrateProjectSettings } from './stores/project-settings-store';
import { normalizeUiError } from './lib/action-runtime';
import { notify } from './stores/notification-store';
import { translate } from './i18n';
import { hydrateJtpTools, wireJtpTools, wireJtpEvents } from './stores/jtp-store';

function installGlobalErrorFallbacks(): void {
  window.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    const error = normalizeUiError(event.reason);
    console.error('[renderer] unhandled rejection', event.reason);
    notify({
      dedupeKey: `renderer:unhandled:${error.message}`,
      title: translate('errors.unhandledTitle'),
      message: error.message,
      sticky: true,
      domain: error.domain,
      ...(error.incidentId ? { incidentId: error.incidentId } : {}),
    });
  });
  window.addEventListener('error', (event) => {
    const error = normalizeUiError(event.error ?? event.message);
    console.error('[renderer] uncaught error', event.error ?? event.message);
    notify({
      dedupeKey: `renderer:uncaught:${error.message}`,
      title: translate('errors.unhandledTitle'),
      message: error.message,
      sticky: true,
      domain: error.domain,
    });
  });
}

function renderBootstrapFailure(cause: unknown): void {
  const error = normalizeUiError(cause);
  console.error('[renderer] bootstrap failed', cause);
  const container = document.getElementById('root');
  if (!container) return;
  container.replaceChildren();
  const main = document.createElement('main');
  main.setAttribute('role', 'alert');
  main.style.cssText = 'display:flex;height:100%;align-items:center;justify-content:center;padding:24px;font-family:system-ui';
  const section = document.createElement('section');
  section.style.cssText = 'width:100%;max-width:520px';
  const title = document.createElement('h1');
  title.textContent = translate('errors.bootstrapFailedTitle');
  title.style.cssText = 'font-size:18px;margin:0 0 10px';
  const message = document.createElement('p');
  message.textContent = error.message;
  message.style.cssText = 'font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere;opacity:.75';
  const incident = document.createElement('code');
  incident.textContent = error.incidentId ?? crypto.randomUUID();
  incident.style.cssText = 'display:block;margin-top:12px;font-size:12px;opacity:.65';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = translate('errors.reload');
  retry.style.cssText = 'margin-top:16px;padding:8px 12px;border:1px solid currentColor;border-radius:4px;background:transparent;color:inherit';
  retry.addEventListener('click', () => window.location.reload());
  section.append(title, message, incident, retry);
  main.append(section);
  container.append(main);
}

/** Upper bound for one bootstrap hydration step before the UI renders anyway. */
const HYDRATION_BOUND_MS = 35_000;

/**
 * Wait for a hydration step, but at most HYDRATION_BOUND_MS. Rejections keep
 * propagating (bootstrap failure screen) exactly as before; only a step that
 * neither resolves nor rejects is cut short.
 */
async function hydrateBounded(label: string, step: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const bound = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), HYDRATION_BOUND_MS);
  });
  // The step may still settle after the bound; never leave it unhandled.
  step.catch(() => undefined);
  try {
    const outcome = await Promise.race([step.then(() => 'done' as const), bound]);
    if (outcome === 'timeout') {
      console.warn(`[bootstrap] ${label} did not finish within ${HYDRATION_BOUND_MS / 1000} s; rendering without waiting`);
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function bootstrap(): Promise<void> {
  // Settings (theme included) load before first paint — no flash of the
  // wrong theme; index.html's static data-theme covers the load gap.
  await initSettingsStore();
  wireJtpTools();
  wireJtpEvents();
  void hydrateJtpTools().catch(() => undefined);

  wireInterrupts();
  // Diagnostics only: logs in main and warns here when main runs other code.
  void checkBuildConsistency().catch(() => undefined);

  // A conflict or write failure rejects the close handshake and leaves the
  // document mounted for recovery.
  window.api.on(EVENTS.APP_FLUSH_BEFORE_QUIT, () => {
    void editorStore
      .flushBeforeSwitch('before-quit')
      .then((ok) => window.api.invoke(CHANNELS.APP_FLUSH_DONE, { ok }))
      .catch(() => window.api.invoke(CHANNELS.APP_FLUSH_DONE, { ok: false }));
  });
  const bootstrapState = await window.api.invoke<undefined, WindowBootstrapState>(
    CHANNELS.WINDOW_BOOTSTRAP,
  );
  if (bootstrapState.activeScope) {
    // Every step is bounded: a query that never answers must not keep the
    // window blank (issue 2026-12-02, plan C.2). A step that runs late still
    // lands in its store after the first paint; restore retries on its own.
    await hydrateBounded('project restore', projectStore.restoreActive(bootstrapState.activeScope));
    await hydrateBounded('project settings', hydrateProjectSettings());
    // Session projection is event-fed; reloads recover the still-live pool
    // without replaying project.open and restarting project backends.
    await hydrateBounded('sessions', hydrateSessions());
    await hydrateBounded('agent sessions', hydrateIrisAgentSessions());
  }

  const container = document.getElementById('root');
  if (!container) throw new Error('#root not found');
  createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );

  if (bootstrapState.activeScope) void offerPromptProjectionRepair();

  // Open the project THIS window is bound to (main is the authority on the
  // window→project binding; multi-window, each window gets its own root).
  // Failures surface in-app.
  if (!bootstrapState.activeScope && bootstrapState.requestedRoot) {
    void openProject(bootstrapState.requestedRoot);
  }
}

installGlobalErrorFallbacks();
void bootstrap().catch(renderBootstrapFailure);
