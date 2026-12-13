/**
 * Running-sessions area at the bottom of the left pane (issue
 * 2026-12-11-左栏下方显示所有正在运行的终端). Lists sessions that are still
 * working, need the user, or (optionally) sit idle, so they stay in sight when
 * the document they hang on is folded away in the tree.
 *
 * Renders nothing when disabled or when no session qualifies — the area costs
 * no space while nothing runs.
 */
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { DEFAULT_WORKSPACE_PATH } from '@shared/layout';
import type { IrisWorkspace, ProjectScope } from '@shared/types';
import { cn } from '@renderer/lib/utils';
import { docDisplayTitle, findDocByPath } from '@renderer/lib/doc-utils';
import { workspaceLabel } from '@renderer/lib/collect-docs';
import {
  sessionProjectionAnchorKey,
  useSessionProjections,
  type SessionProjection,
} from '@renderer/lib/session-projection';
import {
  orderRunningEntries,
  reconcileRunningOrder,
  selectRunningSessions,
  topRunningBadge,
  type RunningOrderItem,
  type RunningSessionEntry,
} from '@renderer/lib/running-sessions';
import { anchorShownInTree } from '@renderer/lib/lens-visibility';
import { useLensPrefs } from '@renderer/stores/lens-prefs';
import { closeProjectedSession } from '@renderer/lib/session-projection-actions';
import { activateTerminalSession } from '@renderer/lib/session-actions';
import { leftPanePrefs, useLeftPanePrefs } from '@renderer/lib/left-pane-prefs';
import { SessionDot } from '@renderer/components/ui/session-dot';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu';
import { projectStore, useProject, type MiddleView } from '@renderer/stores/project-store';
import { useSettings } from '@renderer/stores/settings-store';
import { sessionViewStore, useSelectedSessionView } from '@renderer/stores/session-view-store';
import { workspaceAnchorKey } from '@renderer/stores/session-store';

/** Row height in px; the list's max height is maxRows × this. */
const ROW_HEIGHT = 28;

function viewAnchorKey(view: MiddleView): string | null {
  if (view.kind === 'doc') return view.path;
  if (view.kind === 'root') return workspaceAnchorKey(DEFAULT_WORKSPACE_PATH);
  if (view.kind === 'workspace') return workspaceAnchorKey(view.path);
  return null;
}

function anchorTitle(
  session: SessionProjection,
  workspaces: readonly IrisWorkspace[],
  hubSuffix: string,
): string {
  if (session.anchor.kind === 'workspace') {
    return `${workspaceLabel(workspaces, session.anchor.path)} · ${hubSuffix}`;
  }
  const doc = findDocByPath(workspaces, session.anchor.path);
  if (doc) return docDisplayTitle(doc);
  const name = session.anchor.path.split('/').at(-1) ?? session.anchor.path;
  return name.replace(/\.(md|html?)$/i, '');
}

/** Same navigation as clicking the session elsewhere: select it on its
 *  anchor, then open that document or hub. */
function activate(session: SessionProjection, scope: ProjectScope | null): void {
  // reveal: false — unfolding the tree here would drop the clicked row from a
  // "not in tree" list, right under the pointer.
  if (session.kind === 'terminal') {
    void activateTerminalSession(session.id, { reveal: false });
    return;
  }
  if (scope) sessionViewStore.select(scope, sessionProjectionAnchorKey(session.anchor), session.key);
  if (session.anchor.kind === 'document') {
    void projectStore.selectDoc(session.anchor.path, { reveal: false });
  } else if (session.anchor.path === DEFAULT_WORKSPACE_PATH) void projectStore.selectRoot();
  else void projectStore.selectWorkspace(session.anchor.path);
}

function RunningRow({
  entry,
  label,
  detail,
  current,
  fallbackSelected,
}: {
  entry: RunningSessionEntry;
  label: string;
  detail: string | null;
  /** The middle pane shows this row's anchor and the document tree has no row
   *  for it — one selection highlight in the pane at a time, the tree's first. */
  current: boolean;
  /** This is the session its anchor shows when nothing was picked explicitly. */
  fallbackSelected: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const { scope } = useProject();
  const { session } = entry;
  const anchorKey = sessionProjectionAnchorKey(session.anchor);
  const selected = useSelectedSessionView(scope, anchorKey);
  const active = current && (selected === null ? fallbackSelected : selected === session.key);
  const progress = session.programStatus?.progress;
  const tooltip = [
    label,
    detail,
    session.programStatus?.msg,
    session.anchor.kind === 'document' ? session.anchor.path : null,
  ].filter(Boolean).join('\n');

  return (
    <ContextMenu>
      <Tooltip>
      <ContextMenuTrigger asChild>
        <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={() => activate(session, scope)}
          className={cn(
            'flex w-full shrink-0 items-center gap-2 rounded-sm px-2 text-left text-sm leading-tight',
            active ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
          )}
          style={{ height: ROW_HEIGHT }}
        >
          <SessionDot badge={entry.badge} />
          <span className="min-w-0 truncate">{label}</span>
          {detail && (
            <span className="min-w-0 truncate text-xs text-muted-foreground/70">{detail}</span>
          )}
          {typeof progress === 'number' ? (
            <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {Math.round(progress)}%
            </span>
          ) : session.kind === 'iris-agent' ? (
            <span className="ml-auto shrink-0 text-[11px] text-muted-foreground/60">Agent</span>
          ) : null}
        </button>
        </TooltipTrigger>
      </ContextMenuTrigger>
      <TooltipContent side="right" className="max-w-80 whitespace-pre-line break-all">
        {tooltip}
      </TooltipContent>
      </Tooltip>
      <ContextMenuContent>
        <ContextMenuItem
          className="text-destructive focus:text-destructive"
          onClick={() => void closeProjectedSession(session)}
        >
          {t('layout.closeSession')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function RunningSessionsPanel(): JSX.Element | null {
  const { t } = useTranslation();
  const settings = useSettings();
  const { scope, scan, view, phase } = useProject();
  const prefs = useLeftPanePrefs(scope?.root ?? null);
  const projections = useSessionProjections();
  const { filter } = useLensPrefs();
  const config = settings?.appearance.leftPane.runningSessions;
  // Remembered row order; see reconcileRunningOrder for why rows stay put.
  const orderRef = useRef<RunningOrderItem[]>([]);

  const enabled = !!config?.enabled && phase === 'ready' && !!scope;
  const running = enabled && config ? selectRunningSessions(projections, config.include) : [];
  const order = reconcileRunningOrder(orderRef.current, running);
  orderRef.current = order;
  if (!enabled || !config || !scope || running.length === 0) return null;

  const workspaces = scan?.workspaces ?? [];
  const treeShown = !!scan && !scan.layoutError && workspaces.length > 0;
  const visibility = {
    treeShown,
    mode: prefs.mode ?? 'documents',
    filter,
    prefs,
    workspaces,
  } as const;
  const ordered = orderRunningEntries(order, running);
  const entries = config.show === 'all'
    ? ordered
    : ordered.filter((entry) => !anchorShownInTree(entry.session.anchor, visibility));
  if (entries.length === 0) return null;

  const collapsed = prefs.runningCollapsed === true;
  const currentAnchor = viewAnchorKey(view);
  // Anchors with more than one session get the terminal title as a hint, so
  // two rows on the same document can be told apart.
  const perAnchor = new Map<string, number>();
  const newestByAnchor = new Map<string, string>();
  for (const session of projections) {
    const key = sessionProjectionAnchorKey(session.anchor);
    perAnchor.set(key, (perAnchor.get(key) ?? 0) + 1);
    // Projections come oldest first; the right pane falls back to the newest.
    newestByAnchor.set(key, session.key);
  }
  const hubSuffix = t('runningSessions.hubSuffix');
  const toggleLabel = collapsed ? t('runningSessions.expand') : t('runningSessions.collapse');

  return (
    <section
      className="shrink-0 border-t border-border/60 px-1 pb-1 pt-0.5"
      aria-label={t('runningSessions.title')}
    >
      <button
        type="button"
        onClick={() => leftPanePrefs.setRunningCollapsed(scope.root, !collapsed)}
        aria-expanded={!collapsed}
        aria-label={toggleLabel}
        className="flex h-7 w-full items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground hover:bg-muted"
      >
        {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        <span>{t('runningSessions.title')}</span>
        <span className="tabular-nums">· {entries.length}</span>
        {collapsed && <SessionDot badge={topRunningBadge(entries)} className="ml-auto" />}
      </button>
      {!collapsed && (
        <div
          className="flex flex-col overflow-y-auto"
          style={{ maxHeight: config.maxRows * ROW_HEIGHT }}
        >
          {entries.map((entry) => {
            const { session } = entry;
            const anchorKey = sessionProjectionAnchorKey(session.anchor);
            const shared = (perAnchor.get(anchorKey) ?? 0) > 1;
            const detail = shared ? session.title : null;
            return (
              <RunningRow
                key={session.key}
                entry={entry}
                label={anchorTitle(session, workspaces, hubSuffix)}
                detail={detail}
                current={
                  currentAnchor === anchorKey &&
                  !anchorShownInTree(session.anchor, visibility)
                }
                fallbackSelected={newestByAnchor.get(anchorKey) === session.key}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
