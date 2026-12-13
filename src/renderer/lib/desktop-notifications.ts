/**
 * Desktop notifications, renderer side: watch the session projections for
 * explicit status transitions, describe them in the person's language, and
 * hand each candidate to main, which applies focus / settings / throttling and
 * talks to the operating system. A clicked notification comes back here as
 * NOTIFICATION_ACTIVATED and navigates to the session.
 */
import { CHANNELS, EVENTS } from '@shared/protocol';
import type {
  DesktopNotificationRequest,
  DesktopNotificationShowResult,
  DesktopNotificationTarget,
} from '@shared/types';
import { DEFAULT_WORKSPACE_PATH } from '@shared/layout';
import { translate } from '@renderer/i18n';
import { sessionStore, workspaceAnchorKey } from '@renderer/stores/session-store';
import { irisAgentStore } from '@renderer/stores/iris-agent-store';
import { projectStore, type MiddleView } from '@renderer/stores/project-store';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';
import { sessionViewStore } from '@renderer/stores/session-view-store';
import { getSettings } from '@renderer/stores/settings-store';
import { stripDocExtension } from '@shared/html-doc';
import { docDisplayTitle, findDocByPath } from './doc-utils';
import { activateIrisAgentSession } from './iris-agent-actions';
import { activateTerminalSession } from './session-actions';
import { projectSessions, sessionProjectionAnchorKey, type SessionAnchor, type SessionKey } from './session-projection';
import { SessionTransitionTracker, type SessionNotificationEvent } from './session-notifications';

let wired = false;

export function wireDesktopNotifications(): void {
  if (wired) return;
  wired = true;
  const tracker = new SessionTransitionTracker();
  const check = (): void => {
    const events = tracker.observe(sessionStore.get().sessions, irisAgentStore.get().sessions);
    if (events.length === 0) return;
    if (!getSettings()?.notifications.enabled) return;
    for (const event of events) dispatch(event);
  };
  sessionStore.subscribe(check);
  irisAgentStore.subscribe(check);
  check();

  window.api.on<DesktopNotificationTarget>(EVENTS.NOTIFICATION_ACTIVATED, (target) => {
    void activateTarget(target).catch((error: unknown) => {
      console.warn('[desktop-notifications] activation failed', error);
    });
  });
}

function dispatch(event: SessionNotificationEvent): void {
  const scope = projectScopeState.get();
  if (!scope) return;
  const request: DesktopNotificationRequest = {
    reason: event.reason,
    title: `${statusLabel(event)} · ${event.sessionName}`,
    body: [anchorLabel(event.anchor), event.detail].filter(Boolean).join(' — '),
    target: { kind: event.kind, sessionId: event.sessionId, scope },
    viewing: shownSessionKey() === event.key,
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
  };
  // async-boundary: handled - a notification is best effort; failure is logged only.
  void window.api
    .invoke<DesktopNotificationRequest, DesktopNotificationShowResult>(CHANNELS.NOTIFICATION_SHOW, request)
    .catch((error: unknown) => {
      console.warn('[desktop-notifications] show failed', error);
    });
}

function statusLabel(event: SessionNotificationEvent): string {
  if (event.reason === 'error') return translate('notifications.error');
  if (event.reason === 'done') return translate('notifications.done');
  if (event.agentAttention === 'supervision') return translate('notifications.attentionSupervision');
  if (event.agentAttention === 'auth' || event.blockedKind === 'auth') return translate('notifications.attentionAuth');
  if (event.blockedKind === 'permission') return translate('notifications.attentionPermission');
  if (event.blockedKind === 'question') return translate('notifications.attentionQuestion');
  return translate('notifications.attention');
}

function anchorLabel(anchor: SessionAnchor): string {
  const scan = projectStore.get().scan;
  if (anchor.kind === 'document') {
    const doc = scan ? findDocByPath(scan.workspaces, anchor.path) : null;
    return doc ? docDisplayTitle(doc) : stripDocExtension(anchor.path.split('/').pop() ?? anchor.path);
  }
  const root = projectScopeState.get()?.root ?? '';
  const project = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  if (anchor.path === DEFAULT_WORKSPACE_PATH) return project;
  return `${project} / ${anchor.path.split('/').pop() ?? anchor.path}`;
}

/** The anchor the right pane mirrors (same rule as RightPane). */
function viewAnchorKey(view: MiddleView): string | null {
  if (view.kind === 'root') return workspaceAnchorKey(DEFAULT_WORKSPACE_PATH);
  if (view.kind === 'workspace') return workspaceAnchorKey(view.path);
  if (view.kind === 'doc') return view.path;
  return null;
}

/** The session this window shows right now: the staged one, else the newest. */
export function shownSessionKey(): SessionKey | null {
  const { view, scope } = projectStore.get();
  const anchorKey = viewAnchorKey(view);
  if (!anchorKey) return null;
  const visible = projectSessions(sessionStore.get().sessions, irisAgentStore.get().sessions)
    .filter((session) => sessionProjectionAnchorKey(session.anchor) === anchorKey);
  const selected = sessionViewStore.selected(scope, anchorKey);
  return (visible.find((session) => session.key === selected) ?? visible.at(-1))?.key ?? null;
}

async function activateTarget(target: DesktopNotificationTarget): Promise<void> {
  if (!sameProjectScope(target.scope, projectScopeState.get())) return;
  if (target.kind === 'terminal') {
    await activateTerminalSession(target.sessionId);
    return;
  }
  await activateIrisAgentSession(target.sessionId);
}
