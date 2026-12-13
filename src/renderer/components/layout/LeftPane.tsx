/**
 * Left pane: lens tree + project-level empty states. The pane header carries
 * project, navigation, and status affordances.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppWindow,
  ArrowDownAZ,
  Clock,
  Folder,
  FolderOpen,
  FolderPlus,
  Files,
  GitBranch,
  ListChecks,
  Loader2,
  MoreHorizontal,
  Search,
  X,
} from 'lucide-react';
import type { RecentProject } from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { collectTodos } from '@renderer/lib/collect-docs';
import { cn } from '@renderer/lib/utils';
import { Button } from '@renderer/components/ui/button';
import { CountBadge } from '@renderer/components/ui/count-badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@renderer/components/ui/tooltip';
import { projectStore, useProject, workspaceOfView } from '@renderer/stores/project-store';
import { lensPrefs, useLensPrefs } from '@renderer/stores/lens-prefs';
import {
  openProject,
  openProjectInNewWindow,
  pickAndOpenProject,
} from '@renderer/lib/project-actions';
import { LensTree } from '@renderer/components/lens/LensTree';
import { RawTree } from '@renderer/components/lens/RawTree';
import { InitDialog } from '@renderer/components/project/InitDialog';
import { CreateWorkspaceDialog } from '@renderer/components/project/CreateWorkspaceDialog';
import { SourceControlPanel } from '@renderer/components/git/SourceControlPanel';
import { gitStore, useGit } from '@renderer/stores/git-store';
import { useProjectSettings } from '@renderer/stores/project-settings-store';
import {
  LucideDynamicIcon,
  isLucideIconName,
} from '@renderer/components/ui/lucide-dynamic-icon';
import { runProjectToolbarAction } from '@renderer/lib/project-command-actions';
import { preserveTerminalFocus } from '@renderer/lib/terminal-focus';
import { alertDialog } from '@renderer/components/ui/confirm-dialog';
import { useLeftPanePrefs, type LeftPaneMode } from '@renderer/lib/left-pane-prefs';
import { useSettings } from '@renderer/stores/settings-store';
import { RunningSessionsPanel } from './RunningSessionsPanel';

function EmptyState({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-xs text-muted-foreground">
      {children}
    </div>
  );
}

export function ProjectToolbarActions(): JSX.Element | null {
  const { t } = useTranslation();
  const { snapshot } = useProjectSettings();
  const actions = snapshot?.settings.toolbar.actions ?? [];
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const [slots, setSlots] = useState(1);
  const [pendingIndex, setPendingIndex] = useState<number | null>(null);

  const setContainer = useCallback((element: HTMLDivElement | null): void => {
    resizeObserverRef.current?.disconnect();
    resizeObserverRef.current = null;
    if (!element) return;
    const update = (): void => setSlots(Math.max(1, Math.floor(element.clientWidth / 32)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    resizeObserverRef.current = observer;
  }, []);

  if (!snapshot || snapshot.error || actions.length === 0) return null;
  const visibleCount = actions.length <= slots ? actions.length : Math.max(0, slots - 1);
  const visible = actions.slice(0, visibleCount);
  const overflow = actions.slice(visibleCount);

  const run = async (index: number): Promise<void> => {
    const action = actions[index];
    if (!action || !isLucideIconName(action.icon)) return;
    setPendingIndex(index);
    try {
      await runProjectToolbarAction(index, action, snapshot);
    } catch (err) {
      await alertDialog({
        title: t('projectSettings.runFailed'),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPendingIndex(null);
    }
  };

  return (
    <div
      ref={setContainer}
      className="flex min-w-7 flex-1 items-center justify-end gap-1 overflow-hidden"
    >
      {visible.map((action, index) => (
        <Tooltip key={action.id ?? `legacy:${index}`}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              aria-label={action.description}
              disabled={pendingIndex !== null || !isLucideIconName(action.icon)}
              onClick={() => void run(index)}
            >
              {pendingIndex === index ? (
                <Loader2 className="!size-4 animate-spin" />
              ) : (
                <LucideDynamicIcon name={action.icon} className="!size-4" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {action.description}
            {action.onRepeat === 'restart' && ` · ${t('projectSettings.restart')}`}
          </TooltipContent>
        </Tooltip>
      ))}
      {overflow.length > 0 && (
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0"
                  aria-label={t('projectSettings.moreActions')}
                >
                  <MoreHorizontal className="!size-4" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{t('projectSettings.moreActions')}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start" className="max-w-80" onCloseAutoFocus={preserveTerminalFocus}>
            {overflow.map((action, overflowIndex) => {
              const index = visibleCount + overflowIndex;
              return (
                <DropdownMenuItem
                  key={action.id ?? `legacy:${index}`}
                  aria-label={action.description}
                  disabled={pendingIndex !== null || !isLucideIconName(action.icon)}
                  onClick={() => void run(index)}
                >
                  {pendingIndex === index ? <Loader2 className="h-4 w-4 animate-spin" /> :
                    <LucideDynamicIcon name={action.icon} className="h-4 w-4" />}
                  <span className="truncate">{action.description}</span>
                  {action.onRepeat === 'restart' && (
                    <span className="ml-auto text-xs text-muted-foreground">{t('projectSettings.restartShort')}</span>
                  )}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export function LeftPane(): JSX.Element {
  const { t } = useTranslation();
  const { phase, error, scope, scan, view, rawTree, rawTreeStatus } = useProject();
  const leftPanePrefs = useLeftPanePrefs(scope?.root ?? null);
  const mode = leftPanePrefs.mode ?? 'documents';
  const filesOpen = mode === 'files';
  const gitOpen = mode === 'git';
  const { sort, filter, filterOpen } = useLensPrefs();
  const sortLabel = t(filesOpen
    ? (sort === 'mtime' ? 'layout.fileSortMtime' : 'layout.fileSortAlpha')
    : (sort === 'mtime' ? 'layout.sortMtime' : 'layout.sortAlpha'));
  const filterLabel = t(filesOpen ? 'layout.filterFiles' : 'layout.filterDocuments');
  const [initOpen, setInitOpen] = useState(false);
  const [wsOpen, setWsOpen] = useState(false);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState<string | null>(null);
  const { snapshot: gitSnapshot, loading: gitLoading, pending: gitPending } = useGit();

  useEffect(() => {
    if (phase === 'ready') {
      void gitStore.refresh();
    }
  }, [phase]);

  const retryRawTree = (): void => {
    void projectStore.refreshRawTree().catch((err) => {
      console.warn('[left-pane] file tree retry failed', err);
    });
  };

  const hasLens = phase === 'ready' && !!scan && !scan.layoutError && scan.workspaces.length > 0;
  const todoCount = hasLens && scan ? collectTodos(scan.workspaces, workspaceOfView(view)).length : 0;

  const gitCount = gitSnapshot
    ? Object.values(gitSnapshot.groups).reduce((total, resources) => total + resources.length, 0)
    : 0;
  const gitBranch = gitSnapshot?.branch ?? (gitSnapshot?.detached ? 'HEAD' : 'Git');

  const refreshRecentProjects = async (): Promise<void> => {
    setRecentLoading(true);
    setRecentError(null);
    try {
      const projects = await window.api.invoke<undefined, RecentProject[]>(
        CHANNELS.PROJECT_RECENT_LIST,
      );
      setRecentProjects(projects);
    } catch (err) {
      setRecentError(err instanceof Error ? err.message : String(err));
    } finally {
      setRecentLoading(false);
    }
  };

  // Left-pane presentation settings (Appearance → Left pane).
  const leftPaneSettings = useSettings()?.appearance.leftPane;
  const viewsLayout = leftPaneSettings?.headerLayout === 'views';
  const showNewWorkspace = leftPaneSettings?.showNewWorkspace ?? true;
  // The compact layout only shows a query while its row is open. A query typed
  // in the tool-row layout's box would otherwise keep filtering unseen after
  // switching back, so drop it.
  useEffect(() => {
    if (!viewsLayout && !filterOpen && filter !== '') lensPrefs.setFilter('');
  }, [viewsLayout, filterOpen, filter]);
  // Sort and filter act on the document / file list only.
  const toolsApply = !gitOpen && phase === 'ready' && !!scan?.hasIris;

  const switchMode = (next: LeftPaneMode): void => {
    void projectStore.setLeftPaneMode(next).catch((err) => {
      console.warn('[left-pane] view switch failed', err);
    });
  };

  const sortButton = (disabled: boolean): JSX.Element => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          aria-label={sortLabel}
          disabled={disabled}
          onClick={() => lensPrefs.toggleSort()}
        >
          {sort === 'mtime' ? <Clock className="!size-4" /> : <ArrowDownAZ className="!size-4" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{sortLabel}</TooltipContent>
    </Tooltip>
  );

  // Tool-row layout only: the filter box is always there — type straight into
  // it. Quiet until used: no fill at rest, a fill on hover, a border on focus.
  // px-[5px] + the 1px border puts the 16px icon on the header icons' column.
  const filterBox = (
    <label className="flex h-7 min-w-0 flex-1 cursor-text items-center gap-1.5 rounded-md border border-transparent px-[5px] hover:bg-muted focus-within:border-ring">
      <Search className="size-4 shrink-0 text-muted-foreground" />
      <input
        value={filter}
        placeholder={t(filesOpen ? 'layout.fileFilterPlaceholder' : 'layout.filterPlaceholder')}
        aria-label={filterLabel}
        onChange={(e) => lensPrefs.setFilter(e.target.value.toLowerCase())}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          lensPrefs.setFilter('');
          e.currentTarget.blur();
        }}
        className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/60"
      />
      {filter !== '' && (
        <button
          type="button"
          aria-label={t('common.clear')}
          onClick={() => lensPrefs.setFilter('')}
          className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      )}
    </label>
  );

  // Files and Git are toggles in both layouts: a second click returns to documents.
  const filesButton = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn('h-7 w-7', filesOpen && 'bg-accent text-accent-foreground')}
          aria-label={t('layout.fileTree')}
          aria-pressed={filesOpen}
          onClick={() => switchMode(filesOpen ? 'documents' : 'files')}
        >
          <Files className="!size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t('layout.fileTree')}</TooltipContent>
    </Tooltip>
  );

  const gitButton = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          disabled={phase !== 'ready'}
          className={cn(
            'relative h-7 w-7',
            gitOpen && 'bg-accent text-accent-foreground',
            (gitLoading || gitPending) && 'text-primary',
          )}
          aria-label={t('layout.gitAria', { branch: gitBranch })}
          aria-pressed={gitOpen}
          aria-busy={gitLoading || !!gitPending}
          onClick={() => switchMode(gitOpen ? 'documents' : 'git')}
        >
          <GitBranch className={cn('!size-4', (gitLoading || gitPending) && 'animate-pulse')} />
          <CountBadge count={gitCount} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {gitSnapshot?.branch
          ? t('layout.gitSummary', { branch: gitSnapshot.branch, count: gitCount })
          : t('git.sourceControl')}
      </TooltipContent>
    </Tooltip>
  );

  return (
    <div className="flex h-full flex-col">
      {/*
        Header is a pure utility bar: project identity lives once in the lens
        tree's interactive root node (and always-visible in the title-bar crumb),
        so the name is NOT repeated here — that collapsed the stacked "iris ×3".
      */}
      {/* Views layout: pr-[13px] puts the rightmost 28px button's center 27px from
          the pane edge — the same column as the tool row's sort button and the
          tree's "+" buttons (see the tool row comment below). */}
      <div className={cn('flex h-11 shrink-0 items-center gap-1', viewsLayout ? 'pl-2 pr-[13px]' : 'px-2')}>
        <div className="flex items-center">
          <DropdownMenu onOpenChange={(open) => open && void refreshRecentProjects()}>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    aria-label={t('layout.projectMenu')}
                  >
                    <FolderOpen className="!size-4" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>{t('layout.projectMenu')}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent
              align="start"
              className="max-h-80 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto"
            >
              <DropdownMenuItem onClick={() => void pickAndOpenProject()}>
                <FolderOpen />
                {t('app.openProject')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                {t('layout.recentProjects')}
              </DropdownMenuLabel>
              {recentLoading ? (
                <DropdownMenuItem disabled>
                  <Loader2 className="animate-spin" />
                  {t('common.loading')}
                </DropdownMenuItem>
              ) : recentError ? (
                <div role="alert" className="break-words px-2 py-1.5 text-xs text-destructive">
                  {recentError}
                </div>
              ) : recentProjects.length === 0 ? (
                <DropdownMenuItem disabled>{t('project.noRecent')}</DropdownMenuItem>
              ) : (
                recentProjects.map((project) => (
                  <DropdownMenuItem
                    key={project.path}
                    disabled={!project.exists}
                    aria-label={project.path}
                    className="items-start"
                    onClick={() => void openProject(project.path)}
                  >
                    <Folder className="mt-0.5" />
                    <span className="min-w-0">
                      <span className="block truncate">{project.name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {project.exists ? project.path : `${project.path} (${t('project.pathUnavailable')})`}
                      </span>
                    </span>
                  </DropdownMenuItem>
                ))
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => void openProjectInNewWindow()}>
                <AppWindow />
                {t('app.openProjectNewWindow')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {phase === 'ready' && scan?.hasIris && (
            <>
              {showNewWorkspace && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      onClick={() => setWsOpen(true)}
                    >
                      <FolderPlus className="!size-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t('layout.newWorkspaceHuman')}</TooltipContent>
                </Tooltip>
              )}
              {!viewsLayout && hasLens && (
                <>
                  {/* Sort and filter only apply to documents/files; in Git view they stay
                      in place but disabled so the buttons after them don't shift. */}
                  {sortButton(gitOpen)}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className={cn(
                          'h-7 w-7',
                          filterOpen && !gitOpen && 'bg-accent text-accent-foreground',
                        )}
                        disabled={gitOpen}
                        onClick={() => lensPrefs.toggleFilter()}
                        aria-label={filterLabel}
                        aria-expanded={filterOpen}
                      >
                        <Search className="!size-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{filterLabel}</TooltipContent>
                  </Tooltip>
                  {filesButton}
                </>
              )}
              {viewsLayout && (
                // Documents is the resting view and has no button of its own:
                // Files and Git light up while open, and a second click goes
                // back to documents. Both keep their place in every view.
                <div
                  role="group"
                  aria-label={t('layout.leftPaneViews')}
                  className="ml-1 flex items-center gap-px"
                >
                  {hasLens && filesButton}
                  {gitButton}
                </div>
              )}
              {hasLens && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className={cn(
                        'relative h-7 w-7',
                        viewsLayout && 'ml-1',
                        view.kind === 'todos' && 'bg-accent text-accent-foreground',
                      )}
                      aria-label={t('layout.todosHint')}
                      aria-pressed={view.kind === 'todos'}
                      onClick={() => projectStore.toggleTodos()}
                    >
                      <ListChecks className="!size-4" />
                      <CountBadge count={todoCount} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t('layout.todosHint')}</TooltipContent>
                </Tooltip>
              )}
              {!viewsLayout && gitButton}
            </>
          )}
        </div>
        <ProjectToolbarActions />
      </div>

      {/* Compact layout: unchanged — the magnifier opens this row. */}
      {!viewsLayout && toolsApply && filterOpen && (
        <div className="flex h-8 shrink-0 items-center gap-1 px-2">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={filter}
            placeholder={t(filesOpen ? 'layout.fileFilterPlaceholder' : 'layout.filterPlaceholder')}
            aria-label={filterLabel}
            onChange={(e) => lensPrefs.setFilter(e.target.value.toLowerCase())}
            onKeyDown={(e) => {
              if (e.key === 'Escape') lensPrefs.toggleFilter();
            }}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/50"
          />
          {filter !== '' && (
            <button
              type="button"
              aria-label={t('common.clear')}
              onClick={() => lensPrefs.setFilter('')}
              className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Tool-row layout: view-local tools belong to the list below, so they
          switch with it; the header row above never changes shape between views.
          The row's pr-[13px] centers the sort icon on the tree's "+" column:
          10px reserved scrollbar gutter + LensTree px-1 + row pr-1 + half the
          18px "+" button = 27px = 13px + half of the 28px sort button
          (13 = 10 + 4 + 4 + 9 − 14). */}
      {viewsLayout && toolsApply && (
        <div className="flex h-9 shrink-0 items-center gap-1 pb-1 pl-2 pr-[13px]">
          {filterBox}
          {sortButton(false)}
        </div>
      )}

      {gitOpen ? (
        <div className="min-h-0 flex-1">
          <SourceControlPanel mode="view" refreshOnReady={false} />
        </div>
      ) : (
        // Views layout always reserves the scrollbar gutter, so the tree's "+"
        // column (and the sort button aligned to it) does not shift when the
        // list starts or stops overflowing.
        <div className={cn('min-h-0 flex-1 overflow-y-auto', viewsLayout && '[scrollbar-gutter:stable]')}>
          {phase === 'idle' && (
            <EmptyState>
              <p>{t('layout.startOpenProject')}</p>
              <Button size="sm" variant="secondary" onClick={() => void pickAndOpenProject()}>
                <FolderOpen /> {t('layout.openProject')}
              </Button>
            </EmptyState>
          )}

          {phase === 'opening' && (
            <EmptyState>
              <Loader2 className="h-4 w-4 animate-spin" />
              <p>{t('layout.openingProject')}</p>
            </EmptyState>
          )}

          {phase === 'error' && (
            <EmptyState>
              <p className="text-destructive">{t('layout.projectOpenFailed')}</p>
              <p className="max-w-44 break-all text-muted-foreground">{error}</p>
              <Button size="sm" variant="secondary" onClick={() => void pickAndOpenProject()}>
                <FolderOpen /> {t('layout.chooseAgain')}
              </Button>
            </EmptyState>
          )}

          {phase === 'ready' && scan?.layoutError && (
            <EmptyState>
              <p className="font-medium text-destructive">{t('layout.invalidLayoutTitle')}</p>
              <p className="max-w-56 text-muted-foreground">{t('layout.invalidLayoutHint')}</p>
            </EmptyState>
          )}

          {phase === 'ready' && scan && !scan.hasIris && (
            <EmptyState>
              <p>{t('layout.noIris')}</p>
              <Button size="sm" variant="secondary" onClick={() => setInitOpen(true)}>
                {t('layout.initializeIris')}
              </Button>
              <p className="max-w-48 text-muted-foreground">
                {t('layout.manualInit')}
              </p>
            </EmptyState>
          )}

          {phase === 'ready' && scan?.hasIris && filesOpen && rawTree && rawTreeStatus === 'failed' && (
            <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs text-destructive">
              <span>{t('layout.fileTreeRefreshFailed')}</span>
              <Button size="sm" variant="ghost" className="h-6 px-2" onClick={retryRawTree}>
                {t('layout.fileTreeRetry')}
              </Button>
            </div>
          )}
          {phase === 'ready' && scan?.hasIris && filesOpen && rawTree && (
            <RawTree key={rawTree.absolutePath} root={rawTree} />
          )}
          {phase === 'ready' && scan?.hasIris && filesOpen && !rawTree && (
            <EmptyState>
              {rawTreeStatus === 'failed' ? (
                <>
                  <p className="text-destructive">{t('layout.fileTreeLoadFailed')}</p>
                  <Button size="sm" variant="secondary" onClick={retryRawTree}>
                    {t('layout.fileTreeRetry')}
                  </Button>
                </>
              ) : rawTreeStatus === 'loaded' ? (
                <p>{t('layout.fileTreeEmpty')}</p>
              ) : (
                <p>{t('layout.fileTreeLoading')}</p>
              )}
            </EmptyState>
          )}
          {hasLens && mode === 'documents' && scan && (
            <LensTree workspaces={scan.workspaces} />
          )}
        </div>
      )}

      <RunningSessionsPanel />

      <InitDialog
        open={initOpen}
        onClose={() => setInitOpen(false)}
      />
      <CreateWorkspaceDialog open={wsOpen} onClose={() => setWsOpen(false)} />
    </div>
  );
}
