import '../../src/renderer/lib/preload-api';
import { sendSessionInput, sendSessionResize } from '../../src/renderer/lib/session-io';
import { normalizeUiError } from '../../src/renderer/lib/action-runtime';
import { sessionStore } from '../../src/renderer/stores/session-store';
import { projectScopeState } from '../../src/renderer/stores/project-scope-state';
import { clearNotifications, getNotifications } from '../../src/renderer/stores/notification-store';
import { CHANNELS } from '../../src/shared/protocol';
import type { TerminalSessionInfo } from '../../src/shared/types';

const scope = { root: 'C:/bridge-fixture', generation: 1 };
const session: TerminalSessionInfo = {
  id: 'terminal', docPath: null, workspacePath: '.iris/default', agentId: 'shell', displayName: 'Shell',
  terminalTitle: null, projectRoot: scope.root, projectGeneration: 1,
  cols: 80, rows: 24, pid: 1, state: 'idle', createdAt: 1,
};

async function probe(code: string, channel: string) {
  projectScopeState.set(scope);
  sessionStore.reset([session]);
  clearNotifications();
  const transitions: boolean[] = [];
  const unsubscribe = sessionStore.subscribe(() => {
    transitions.push(sessionStore.get().disconnectedSessionIds.has(session.id));
  });
  await window.api.invoke('bridge:configure', { code, scope, session });
  try {
    if (channel === CHANNELS.SESSION_INPUT) await sendSessionInput(session.id, scope, 'YQ==');
    else await sendSessionResize(session.id, scope, 100, 30);
    throw new Error('Expected I/O rejection');
  } catch (cause) {
    const error = normalizeUiError(cause);
    return {
      error: { code: error.code, message: error.message, incidentId: error.incidentId,
        requestId: error.requestId, domain: error.domain, details: error.details,
        retryable: error.retryable, isError: cause instanceof Error },
      disconnected: sessionStore.get().disconnectedSessionIds.has(session.id),
      transientDisconnect: transitions.includes(true),
      notifications: getNotifications(),
      sessionStillPresent: sessionStore.has(session.id),
    };
  } finally {
    unsubscribe();
    sessionStore.reset([], null);
    clearNotifications();
  }
}

async function probeApi() {
  const echo = await window.api.invoke('bridge:echo', { nested: [false, null, '中文'] }, { correlationId: 'echo-correlation' });
  const undefinedResult = await window.api.invoke('bridge:undefined') === undefined;
  const events: unknown[] = [];
  const unsubscribe = window.api.on('bridge:notification', event => events.push(event));
  await window.api.invoke('bridge:event', { delivered: true });
  unsubscribe();
  await window.api.invoke('bridge:event', { delivered: false });
  let invalidEnvelope = '';
  try { await window.api.invoke('bridge:invalid'); }
  catch (cause) { invalidEnvelope = normalizeUiError(cause).message; }
  try {
    await window.api.invoke('bridge:failure', undefined, { correlationId: 'error-correlation' });
    throw new Error('Expected application error');
  } catch (cause) {
    const { cause: _cause, ...error } = normalizeUiError(cause);
    return { echo, undefinedResult, events, invalidEnvelope, error: { ...error, isError: cause instanceof Error },
      filePath: window.api.getPathForFile(new File(['fixture'], 'fixture.txt')),
      windowsBuild: window.api.windowsBuild };
  }
}

Object.assign(window, { probeTerminalIo: probe, probeApi });
