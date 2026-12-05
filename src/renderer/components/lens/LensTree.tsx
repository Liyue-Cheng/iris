/**
 * The lens tree (software-definition.md §5 左栏): workspaces as group
 * levels, docs classified by type inside each. The issue section shows
 * ACTIVE issues only; reports hide `Backlog` in every workspace.
 *
 * Root and sub-workspaces are symmetric (子工作区平权): both render flat with
 * NO indentation — depth reads from the chevron + bold header, not a rail —
 * and both carry the collapse gesture. The header's chevron folds the
 * workspace's sessions and document type sections; nested child workspaces
 * stay visible. Clicking the header NAME (not the chevron) stages that hub's
 * terminal full-width (root drops the README), so every workspace header
 * doubles as a terminal hub.
 */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleDot,
  Copy,
  ExternalLink,
  EyeOff,
  FilePlus,
  FileWarning,
  FolderOpen,
  FolderPlus,
  FolderRoot,
  Gauge,
  ListChecks,
  NotebookPen,
  Pencil,
  Plus,
  ScrollText,
  SquareTerminal,
  Trash2,
  RefreshCw,
} from 'lucide-react';
import { openCreateDialog } from '@renderer/components/doc/CreateDocDialog';
import { DocContextMenu } from '@renderer/components/doc/DocContextMenu';
import { CreateWorkspaceDialog } from '@renderer/components/project/CreateWorkspaceDialog';
import { Button } from '@renderer/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog';
import { Input } from '@renderer/components/ui/input';
import {
  DEFAULT_WORKSPACE_PATH,
  isValidSectionSegment,
  parentSectionPath,
  sectionAncestors,
  sectionDirPath,
  sectionLeafName,
} from '@shared/layout';
import { buildSectionTree, sectionMatchesFilter, type SectionNode } from '@renderer/lib/section-tree';
import { reorderedSiblings, type SectionDropSide } from '@shared/section-order';
import {
  beginLensDocDrag,
  beginLensSectionDrag,
  droppableLensDrag,
  droppableSectionDrag,
  endLensDrag,
  hoverLensDropTarget,
  lensDropHoverKey,
  lensDropKey,
  releaseLensDragElement,
  subscribeLensDropHover,
} from '@renderer/lib/lens-drag';
import {
  createSection,
  reorderSections,
  moveDocToSection,
  deleteSection,
  renameSection,
} from '@renderer/lib/section-actions';
import { writeClipboardText } from '@renderer/lib/clipboard';
import { openProjectItem, revealProjectItem } from '@renderer/lib/shell-actions';
import {
  workspaceAnchorKey,
} from '@renderer/stores/session-store';
import type { DocType, IrisDoc, IrisSection, IrisWorkspace } from '@shared/types';
import { cn } from '@renderer/lib/utils';
import { docDisplayTitle, findDocByPath, isActiveIssue, shouldShowLensStatusBadge } from '@renderer/lib/doc-utils';
import { lensPrefs, useLensPrefs, type LensSort } from '@renderer/stores/lens-prefs';
import { useSettings } from '@renderer/stores/settings-store';
import { openWorkspaceSession } from '@renderer/lib/session-actions';
import { openIrisAgent } from '@renderer/lib/iris-agent-actions';
import { closeProjectedSession } from '@renderer/lib/session-projection-actions';
import { isActiveDocumentStatus } from '@shared/document-status';
import { StatusBadge } from '@renderer/components/ui/status-badge';
import { SessionDot } from '@renderer/components/ui/session-dot';
import { LauncherMenuItems } from '@renderer/components/layout/RightPane';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@renderer/components/ui/context-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip';
import { setDocDragData } from '@renderer/lib/doc-drag';
import { ExternalSection } from './ExternalSection';
import { projectStore, useProject } from '@renderer/stores/project-store';
import { compareDisplayText } from '@renderer/lib/locale';
import { sessionViewStore, useSelectedSessionView } from '@renderer/stores/session-view-store';
import {
  aggregateProjectionState,
  sessionProjectionAnchorKey,
  useSessionProjectionState,
  useSessionProjections,
} from '@renderer/lib/session-projection';
import {
  leftPanePrefs,
  leftPaneSectionKey,
  leftPaneTypeKey,
  useLeftPanePrefs,
} from '@renderer/lib/left-pane-prefs';

const TYPE_ORDER: DocType[] = ['status', 'issue', 'report', 'misc'];

const TYPE_META: Record<DocType, { label: string; icon: typeof Gauge }> = {
  status: { label: 'status', icon: Gauge },
  issue: { label: 'issue', icon: CircleDot },
  report: { label: 'report', icon: ScrollText },
  misc: { label: 'misc', icon: NotebookPen },
};

/**
 * Session status dot — the left pane is the attention-scheduling panel
 * (软件定义书 §5): ● a session is working / ◐ idle, likely waiting for you /
 * ○ exited only / blank when the doc has no sessions.
 */
function StatusDot({ docPath }: { docPath: string }): JSX.Element {
  const projections = useSessionProjections();
  return <SessionDot state={aggregateProjectionState(projections, docPath)} />;
}

/** Order docs inside one section per the left-pane sort preference. */
function sortDocs(docs: IrisDoc[], sort: LensSort): IrisDoc[] {
  const out = [...docs];
  if (sort === 'mtime') {
    out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  } else {
    out.sort((a, b) => compareDisplayText(docDisplayTitle(a), docDisplayTitle(b)));
  }
  return out;
}

/** Text filter over file name + display title (case-insensitive). */
function matchesFilter(doc: IrisDoc, filter: string): boolean {
  if (filter === '') return true;
  return (
    doc.name.toLowerCase().includes(filter) ||
    docDisplayTitle(doc).toLowerCase().includes(filter)
  );
}

/** A document or its section name matches the text filter. */
function matchesLensFilter(doc: IrisDoc, filter: string): boolean {
  return matchesFilter(doc, filter) || sectionMatchesFilter(doc.sectionPath, filter);
}

/** Whether a workspace holds anything the current text filter keeps. */
function workspaceHasFilterHit(ws: IrisWorkspace, filter: string): boolean {
  return (
    ws.docs.some((doc) => matchesLensFilter(doc, filter)) ||
    ws.sections.some((section) => sectionMatchesFilter(section.path, filter))
  );
}

/**
 * Why the selected document has no row in the lens, if it is hidden by a
 * rule rather than by a fold: its status (the same rule TypeSection applies)
 * or the text filter. Folds are opened by selection itself.
 */
function SelectedDocHiddenNotice({ workspaces }: { workspaces: readonly IrisWorkspace[] }): JSX.Element | null {
  const { t } = useTranslation();
  const { view } = useProject();
  const { filter } = useLensPrefs();
  const projections = useSessionProjections();
  const path = view.kind === 'doc' ? view.path : null;
  const doc = path ? findDocByPath(workspaces, path) : null;
  if (!doc) return null;
  const anchored = projections.some(
    (session) => session.anchor.kind === 'document' && session.anchor.path === doc.path,
  );
  const statusHidden =
    doc.type === 'issue' ? !(isActiveIssue(doc) || anchored) : !isActiveDocumentStatus(doc.status);
  const filterHidden = filter !== '' && !matchesLensFilter(doc, filter);
  if (!statusHidden && !filterHidden) return null;
  return (
    <div
      role="status"
      className="mx-1 flex items-center gap-2 rounded-sm bg-muted px-2 py-1 text-xs text-muted-foreground"
    >
      <EyeOff className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1">
        {statusHidden ? t('layout.selectedHiddenByStatus') : t('layout.selectedHiddenByFilter')}
      </span>
      {!statusHidden && (
        <button
          type="button"
          className="shrink-0 underline-offset-2 hover:text-foreground hover:underline"
          onClick={() => lensPrefs.setFilter('')}
        >
          {t('layout.clearFilter')}
        </button>
      )}
    </div>
  );
}

interface LensActions {
  createWorkspace: () => void;
  renameSection: (target: SectionTarget) => void;
  deleteSection: (target: SectionTarget) => void;
  /** `sectionPath` is the parent ('' = directly in the type folder). */
  createSection: (target: SectionTarget) => void;
}

interface SectionTarget {
  workspacePath: string;
  type: DocType;
  sectionPath: string;
}

const LensActionsContext = createContext<LensActions>({
  createWorkspace: () => {},
  renameSection: () => {},
  deleteSection: () => {},
  createSection: () => {},
});

/** A disappearing row must release its source/target even without dragend. */
function useLensDragElement<T extends HTMLElement>(): RefObject<T> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const element = ref.current;
    return () => releaseLensDragElement(element);
  }, []);
  return ref;
}

function DocRow({ doc }: { doc: IrisDoc }): JSX.Element {
  const { view } = useProject();
  const dragRef = useLensDragElement<HTMLButtonElement>();
  const selected = view.kind === 'doc' && view.path === doc.path;

  return (
    <DocContextMenu docPath={doc.path} docName={doc.name}>
      <button
        ref={dragRef}
        type="button"
        onClick={() => void projectStore.selectDoc(doc.path)}
        draggable
        onDragStart={(e) => {
          setDocDragData(e.dataTransfer, doc.path);
          // Terminals/editors copy the path; section rows move the file.
          e.dataTransfer.effectAllowed = 'copyMove';
          beginLensDocDrag({
            path: doc.path,
            workspacePath: doc.workspacePath,
            type: doc.type,
            sectionPath: doc.sectionPath,
          }, e.currentTarget);
        }}
        onDragEnd={endLensDrag}
        className={cn(
          'group flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm leading-tight',
          selected ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
        )}
        aria-label={doc.path}
      >
        <StatusDot docPath={doc.path} />
        <span className="truncate">{docDisplayTitle(doc)}</span>
        {doc.frontmatterBroken && (
          <FileWarning className="ml-auto h-3.5 w-3.5 shrink-0 text-destructive/80" />
        )}
        {doc.status && shouldShowLensStatusBadge(doc) && (
          <StatusBadge value={doc.status} size="sm" className="ml-auto shrink-0" />
        )}
      </button>
    </DocContextMenu>
  );
}

/**
 * Drop target for moving a lens document into a section ('' = type root).
 * Only a document of the same workspace + type from another section is
 * accepted; anything else keeps its native drag behavior.
 */
function useSectionDrop(workspacePath: string, type: DocType, sectionPath: string): {
  dropActive: boolean;
  dropProps: {
    ref: RefObject<HTMLDivElement>;
    onDragOver: (e: DragEvent) => void;
    onDrop: (e: DragEvent) => void;
  };
} {
  const ref = useLensDragElement<HTMLDivElement>();
  const key = lensDropKey(workspacePath, type, sectionPath);
  const dropActive = useSyncExternalStore(subscribeLensDropHover, () => lensDropHoverKey() === key);
  return {
    dropActive,
    dropProps: {
      ref,
      onDragOver: (e) => {
        if (!droppableLensDrag(workspacePath, type, sectionPath)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        hoverLensDropTarget(key, e.currentTarget as HTMLElement);
      },
      onDrop: (e) => {
        const drag = droppableLensDrag(workspacePath, type, sectionPath);
        if (!drag) return;
        endLensDrag();
        e.preventDefault();
        e.stopPropagation();
        void moveDocToSection(drag.path, sectionPath);
      },
    },
  };
}

/**
 * Reordering by drag: a section row accepts a dragged sibling section (same
 * workspace, type and parent). The header's midpoint chooses before/after;
 * its expanded contents choose after. The line marks the whole subtree's edge.
 */
function useSectionReorder(
  workspacePath: string,
  type: DocType,
  node: SectionNode,
  siblings: readonly string[],
  headerRef: RefObject<HTMLDivElement>,
): {
  ref: RefObject<HTMLDivElement>;
  side: SectionDropSide | null;
  onDragOver: (e: DragEvent) => boolean;
  onDrop: (e: DragEvent) => boolean;
} {
  const ref = useLensDragElement<HTMLDivElement>();
  const { filter } = useLensPrefs();
  const parentPath = parentSectionPath(node.path);
  const beforeKey = lensDropKey(workspacePath, type, node.path, 'before');
  const afterKey = lensDropKey(workspacePath, type, node.path, 'after');
  const hovered = useSyncExternalStore(subscribeLensDropHover, () => {
    const current = lensDropHoverKey();
    const side = current === beforeKey ? 'before' : current === afterKey ? 'after' : null;
    const drag = droppableSectionDrag(workspacePath, type, parentPath, node.name);
    if (!side || !drag || filter !== '') return null;
    // A scan can change the order while the pointer stands still. Do not keep
    // advertising a slot that has become a no-op (or whose source disappeared).
    return reorderedSiblings(siblings, drag.name, node.name, side).some((name, i) => name !== siblings[i])
      ? side : null;
  });
  const sideOf = (e: DragEvent): SectionDropSide => {
    const rect = headerRef.current!.getBoundingClientRect();
    return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };
  const targetOf = (e: DragEvent): { side: SectionDropSide; names: string[]; changed: boolean } | null => {
    if (filter !== '' || !headerRef.current) return null;
    const drag = droppableSectionDrag(workspacePath, type, parentPath, node.name);
    if (!drag) return null;
    const side = sideOf(e);
    const names = reorderedSiblings(siblings, drag.name, node.name, side);
    return { side, names, changed: names.some((name, i) => name !== siblings[i]) };
  };
  return {
    ref,
    side: hovered,
    onDragOver: (e) => {
      const target = targetOf(e);
      if (!target) return false;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = target.changed ? 'move' : 'none';
      hoverLensDropTarget(
        target.changed ? (target.side === 'before' ? beforeKey : afterKey) : null,
        e.currentTarget as HTMLElement,
      );
      return true;
    },
    onDrop: (e) => {
      const target = targetOf(e);
      if (!target) return false;
      endLensDrag();
      e.preventDefault();
      e.stopPropagation();
      if (target.changed) void reorderSections({ workspacePath, type, parentPath, names: target.names });
      return true;
    },
  };
}

/** Docs directly in a node, then its child sections (recursively). */
function SectionBody({
  node,
  workspacePath,
  type,
  depth,
}: {
  node: SectionNode;
  workspacePath: string;
  type: DocType;
  depth: number;
}): JSX.Element {
  const { sort } = useLensPrefs();
  return (
    <>
      {sortDocs(node.docs, sort).map((d) => (
        <DocRow key={d.path} doc={d} />
      ))}
      {node.children.map((child) => (
        <SectionRow
          key={child.path}
          node={child}
          siblings={node.children.map((sibling) => sibling.name)}
          workspacePath={workspacePath}
          type={type}
          depth={depth}
        />
      ))}
    </>
  );
}

/**
 * One section: `[chevron | name | count | +]`. Indentation happens only
 * inside a type section (sections are the only nested level of the lens).
 * No divider lines: the folder icon and indentation carry the grouping.
 */
function SectionRow({
  node,
  siblings,
  workspacePath,
  type,
  depth,
}: {
  node: SectionNode;
  /** Names of this section and its siblings, in display order. */
  siblings: readonly string[];
  workspacePath: string;
  type: DocType;
  depth: number;
}): JSX.Element {
  const { t } = useTranslation();
  const { scope } = useProject();
  const prefs = useLeftPanePrefs(scope?.root ?? null);
  const { filter } = useLensPrefs();
  const actions = useContext(LensActionsContext);
  const open = prefs.sections[leftPaneSectionKey(workspacePath, type, node.path)] ?? true;
  const sectionOpen = filter !== '' ? true : open;
  const { dropActive, dropProps } = useSectionDrop(workspacePath, type, node.path);
  const reorder = useSectionReorder(workspacePath, type, node, siblings, dropProps.ref);
  const dirPath = sectionDirPath(workspacePath, type, node.path);

  return (
    <div
      ref={reorder.ref}
      data-section-block={node.path}
      className="relative"
      style={{ paddingLeft: depth === 0 ? 0 : 10 }}
      onDragOver={reorder.onDragOver}
      onDrop={reorder.onDrop}
    >
      {reorder.side && (
        <span
          aria-hidden
          data-section-drop-side={reorder.side}
          style={{ left: depth === 0 ? 0 : 10 }}
          className={cn(
            'pointer-events-none absolute right-0 z-10 h-0.5 rounded-full bg-primary',
            reorder.side === 'before' ? '-top-px' : '-bottom-px',
          )}
        />
      )}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            {...dropProps}
            // Sections reorder among their siblings; the order is the
            // filtered view's while filtering, so dragging is off then.
            draggable={filter === ''}
            onDragStart={(e) => {
              if (filter !== '' || e.target !== e.currentTarget) {
                e.preventDefault();
                return;
              }
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('application/x-iris-section', dirPath);
              beginLensSectionDrag({
                workspacePath,
                type,
                parentPath: parentSectionPath(node.path),
                name: node.name,
              }, e.currentTarget);
            }}
            onDragEnd={endLensDrag}
            data-section-path={node.path}
            className={cn(
              'group/sectionrow relative flex items-center gap-1 rounded-sm pr-1 data-[state=open]:bg-muted',
              dropActive && 'bg-accent',
            )}
          >
            <button
              type="button"
              aria-label={open ? t('layout.collapse') : t('layout.expand')}
              disabled={filter !== ''}
              onClick={() => {
                if (scope && filter === '') {
                  leftPanePrefs.setSectionOpen(scope.root, workspacePath, type, node.path, !open);
                }
              }}
              className="shrink-0 px-1 py-1 text-muted-foreground hover:text-foreground"
            >
              {sectionOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => {
                if (scope && filter === '') {
                  leftPanePrefs.setSectionOpen(scope.root, workspacePath, type, node.path, !open);
                }
              }}
              className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-xs font-medium text-foreground/80"
              aria-label={t('layout.sectionLabel', { name: node.path })}
            >
              <span className="truncate">{node.name}</span>
              <span className="font-normal text-muted-foreground/60">{node.count}</span>
            </button>
            <button
              type="button"
              aria-label={t('layout.newDocumentInSection', { section: node.path })}
              onClick={() => openCreateDialog({ workspacePath, type, sectionPath: node.path })}
              className="rounded-sm p-0.5 text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground group-hover/sectionrow:opacity-100 focus-visible:opacity-100"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <ContextMenuLabel className="truncate">{node.path}</ContextMenuLabel>
          <ContextMenuItem onClick={() => openCreateDialog({ workspacePath, type, sectionPath: node.path })}>
            <FilePlus /> {t('layout.newDocumentHere')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => actions.createSection({ workspacePath, type, sectionPath: node.path })}>
            <FolderPlus /> {t('layout.newSubsection')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => actions.renameSection({ workspacePath, type, sectionPath: node.path })}>
            <Pencil /> {t('layout.renameSection')}
          </ContextMenuItem>
          <ContextMenuItem
            className="text-destructive focus:text-destructive"
            onClick={() => actions.deleteSection({ workspacePath, type, sectionPath: node.path })}
          >
            <Trash2 /> {t('layout.deleteSection')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => void writeClipboardText(dirPath)}>
            <Copy /> {t('common.copyPath')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => void openProjectItem(dirPath)}>
            <FolderOpen /> {t('layout.openFolder')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => void revealProjectItem(dirPath)}>
            <ExternalLink /> {t('common.reveal')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {sectionOpen && (
        <div style={{ paddingLeft: 10 }}>
          <SectionBody node={node} workspacePath={workspacePath} type={type} depth={depth + 1} />
        </div>
      )}
    </div>
  );
}

/**
 * Right-click menu on a type header (`ISSUE 12 +`): create a document or a
 * top-level section here, open the collection, and the folder's file
 * operations.
 */
function TypeContextMenu({
  type,
  workspacePath,
  children,
}: {
  type: DocType;
  workspacePath: string;
  children: ReactNode;
}): JSX.Element {
  const { t } = useTranslation();
  const actions = useContext(LensActionsContext);
  const { label } = TYPE_META[type];
  const dirPath = sectionDirPath(workspacePath, type, '');
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuLabel className="truncate">{dirPath}</ContextMenuLabel>
        <ContextMenuItem onClick={() => openCreateDialog({ workspacePath, type })}>
          <FilePlus /> {t('layout.newDocument', { type: label })}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => actions.createSection({ workspacePath, type, sectionPath: '' })}>
          <FolderPlus /> {t('layout.newSection')}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => void projectStore.openCollection(type, workspacePath)}>
          <ListChecks /> {t('layout.openCollectionMenu', { type: label })}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => void writeClipboardText(dirPath)}>
          <Copy /> {t('common.copyPath')}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => void openProjectItem(dirPath)}>
          <FolderOpen /> {t('layout.openFolder')}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => void revealProjectItem(dirPath)}>
          <ExternalLink /> {t('common.reveal')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function TypeSection({
  type,
  docs,
  sections,
  workspacePath,
}: {
  type: DocType;
  docs: IrisDoc[];
  /** Section folders of this type (empty ones included), with their order rank. */
  sections: IrisSection[];
  workspacePath: string;
}): JSX.Element | null {
  const { t } = useTranslation();
  const { scope } = useProject();
  const prefs = useLeftPanePrefs(scope?.root ?? null);
  const open = prefs.types[leftPaneTypeKey(workspacePath, type)] ?? true;
  const { filter } = useLensPrefs();
  const projections = useSessionProjections();
  const { label, icon: Icon } = TYPE_META[type];
  const { dropActive, dropProps } = useSectionDrop(workspacePath, type, '');

  // Lens filters: issues show active ones plus any inactive issue that still
  // anchors a terminal. Exited sessions count too: their scrollback remains
  // available until the user explicitly closes the session. Reports use the
  // same shared activity semantics. Then the text filter applies: a doc name
  // hit keeps the doc (and its ancestor sections), a section name hit keeps
  // that section's whole subtree.
  const lensDocs =
    type === 'issue'
      ? docs.filter(
          (doc) =>
            isActiveIssue(doc) ||
            projections.some((session) => session.anchor.kind === 'document' && session.anchor.path === doc.path),
        )
      : docs.filter((d) => isActiveDocumentStatus(d.status));
  const visibleDocs = lensDocs.filter(
    (d) => matchesFilter(d, filter) || sectionMatchesFilter(d.sectionPath, filter),
  );
  // Empty section folders always show; while filtering only those whose
  // name matches. Drop the whole type when nothing matches, force the rest open.
  const sectionPaths = sections.map((section) => section.path);
  const visibleSections =
    filter === '' ? sectionPaths : sectionPaths.filter((path) => sectionMatchesFilter(path, filter));
  if (filter !== '' && visibleDocs.length === 0 && visibleSections.length === 0) return null;
  const sectionOpen = filter !== '' ? true : open;
  const ranks = new Map(sections.map((section) => [section.path, section.rank]));
  const tree = buildSectionTree(visibleDocs, visibleSections, ranks);

  return (
    <div className="group/section">
      <TypeContextMenu type={type} workspacePath={workspacePath}>
      <div
        {...dropProps}
        className={cn(
          'flex items-center gap-1 rounded-sm pr-1 data-[state=open]:bg-muted',
          dropActive && 'bg-accent',
        )}
      >
        <button
          type="button"
          aria-label={open ? t('layout.collapse') : t('layout.expand')}
          disabled={filter !== ''}
          onClick={() => {
            if (scope && filter === '') {
              leftPanePrefs.setTypeOpen(scope.root, workspacePath, type, !open);
            }
          }}
          className="shrink-0 px-1 py-0.5 text-muted-foreground hover:text-foreground"
        >
          {sectionOpen ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          data-collection-entry-type={type}
          data-collection-entry-workspace={workspacePath}
          aria-label={t('layout.openCollection', { type: label })}
          onClick={() => projectStore.openCollection(type, workspacePath)}
          className="flex min-w-0 flex-1 items-center gap-2 py-1 text-xs font-medium uppercase tracking-wider text-muted-foreground hover:text-foreground"
        >
          <Icon className="h-3.5 w-3.5" style={{ color: `var(--iris-type-${type}, currentColor)` }} />
          {label}
          <span className="ml-1 font-normal text-muted-foreground/60">{visibleDocs.length}</span>
        </button>
        <button
          type="button"
          aria-label={t('layout.newDocument', { type: label })}
          onClick={() => openCreateDialog({ workspacePath, type })}
          className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      </TypeContextMenu>
      {sectionOpen && (
        <div className="pb-1">
          <SectionBody node={tree} workspacePath={workspacePath} type={type} depth={0} />
          {visibleDocs.length === 0 && visibleSections.length === 0 && (
            <div className="px-7 py-0.5 text-xs text-muted-foreground/50">
              {type === 'issue' && docs.length > 0 ? t('layout.noActiveIssues') : t('common.empty')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Create an empty section inside a type folder or inside another section. */
function CreateSectionDialog({
  target,
  onClose,
}: {
  target: SectionTarget | null;
  onClose: () => void;
}): JSX.Element | null {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastTarget, setLastTarget] = useState<SectionTarget | null>(null);
  if (target !== lastTarget) {
    setLastTarget(target);
    setName('');
    setError(null);
    setBusy(false);
  }
  if (!target) return null;
  const trimmed = name.trim();
  const valid = trimmed !== '' && isValidSectionSegment(trimmed);
  const parentDir = sectionDirPath(target.workspacePath, target.type, target.sectionPath);

  const submit = async (): Promise<void> => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const sectionPath = target.sectionPath === '' ? trimmed : `${target.sectionPath}/${trimmed}`;
      await createSection({ workspacePath: target.workspacePath, type: target.type, sectionPath });
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {target.sectionPath === '' ? t('layout.newSection') : t('layout.newSubsection')}
            <span className="ml-2 text-xs font-normal text-muted-foreground">{parentDir}/</span>
          </DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          placeholder={t('layout.sectionName')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
          aria-invalid={trimmed !== '' && !valid}
        />
        {trimmed !== '' && !valid && <p className="text-xs text-destructive">{t('layout.sectionNameInvalid')}</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={!valid || busy}>
            {t('common.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Rename one section folder (leaf name only; same parent). */
function RenameSectionDialog({
  target,
  onClose,
}: {
  target: SectionTarget | null;
  onClose: () => void;
}): JSX.Element | null {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastTarget, setLastTarget] = useState<SectionTarget | null>(null);
  if (target !== lastTarget) {
    setLastTarget(target);
    setName(target ? sectionLeafName(target.sectionPath) : '');
    setError(null);
    setBusy(false);
  }
  if (!target) return null;
  const trimmed = name.trim();
  const valid = trimmed !== '' && isValidSectionSegment(trimmed);

  const submit = async (): Promise<void> => {
    if (!valid || busy) return;
    if (trimmed === sectionLeafName(target.sectionPath)) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await renameSection({ ...target, newName: trimmed });
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {t('layout.renameSection')}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {sectionDirPath(target.workspacePath, target.type, target.sectionPath)}/
            </span>
          </DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
          aria-invalid={!valid}
        />
        {!valid && trimmed !== '' && <p className="text-xs text-destructive">{t('layout.sectionNameInvalid')}</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={!valid || busy}>
            {t('common.rename')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Delete one section: either only the folder (its documents and subsections
 * move up into the parent) or the folder with everything in it (system
 * trash). Sessions anchored to trashed documents move to the workspace.
 */
function DeleteSectionDialog({
  target,
  onClose,
}: {
  target: SectionTarget | null;
  onClose: () => void;
}): JSX.Element | null {
  const { t } = useTranslation();
  const { scan } = useProject();
  const { terminalSessions: sessions } = useSessionProjectionState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastTarget, setLastTarget] = useState<SectionTarget | null>(null);
  if (target !== lastTarget) {
    setLastTarget(target);
    setError(null);
    setBusy(false);
  }
  if (!target) return null;

  const { workspacePath, type, sectionPath } = target;
  const ws = scan?.workspaces.find((candidate) => candidate.path === workspacePath);
  const inside = (path: string): boolean => path === sectionPath || path.startsWith(`${sectionPath}/`);
  const docs = (ws?.docs ?? []).filter((d) => d.type === type && inside(d.sectionPath));
  const subsections = new Set<string>();
  for (const section of ws?.sections ?? []) {
    if (section.type === type && section.path !== sectionPath && inside(section.path)) subsections.add(section.path);
  }
  for (const d of docs) {
    for (const path of sectionAncestors(d.sectionPath)) {
      if (path !== sectionPath && inside(path)) subsections.add(path);
    }
  }
  const docPaths = new Set(docs.map((d) => d.path));
  const anchored = sessions.filter((s) => s.docPath !== null && docPaths.has(s.docPath));
  const parent = parentSectionPath(sectionPath);
  const parentLabel = parent === '' ? type : parent;

  const run = async (mode: 'keep-docs' | 'all'): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const done = await deleteSection(target, mode, anchored.map((s) => s.id));
      if (done) onClose();
      else setBusy(false);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2">
            <Trash2 className="h-4 w-4 shrink-0 text-destructive" />
            {t('layout.deleteSection')}
            <span className="truncate text-xs font-normal text-muted-foreground">
              {sectionDirPath(workspacePath, type, sectionPath)}/
            </span>
          </DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {docs.length === 0 && subsections.size === 0
            ? t('layout.deleteSectionEmpty')
            : t('layout.deleteSectionContents', { docs: docs.length, sections: subsections.size })}
        </p>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void run('keep-docs')}
            className="rounded-md border border-input px-3 py-2 text-left hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
          >
            <div className="text-sm font-medium">{t('layout.deleteSectionKeepDocs')}</div>
            <div className="text-xs text-muted-foreground">
              {t('layout.deleteSectionKeepDocsHint', { parent: parentLabel })}
            </div>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run('all')}
            className="rounded-md border border-destructive/40 px-3 py-2 text-left hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-50"
          >
            <div className="text-sm font-medium text-destructive">{t('layout.deleteSectionAll')}</div>
            <div className="text-xs text-muted-foreground">{t('layout.deleteSectionAllHint')}</div>
            {anchored.length > 0 && (
              <div className="mt-1 text-xs text-muted-foreground">
                {t('layout.deleteSectionSessions', { sessions: anchored.map((s) => s.displayName).join(', ') })}
              </div>
            )}
          </button>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Stage a workspace hub's terminal full-width (default → selectRoot). */
function selectHub(workspacePath: string): void {
  if (workspacePath === DEFAULT_WORKSPACE_PATH) void projectStore.selectRoot();
  else void projectStore.selectWorkspace(workspacePath);
}

/**
 * The new-session +, beside a workspace header (主页重设计 + 子工作区平权):
 * spawns a hub session (docPath null, NO FOCUS_DOC) grouped under this
 * workspace. Both the root and every sub-workspace get one — terminal parity.
 * When Iris Agent is enabled the same menu also offers an Agent session on the
 * workspace anchor, so the two session domains launch from identical places.
 */
function NewWorkspaceSessionButton({
  workspacePath,
  label,
}: {
  workspacePath: string;
  label: string;
}): JSX.Element {
  const { t } = useTranslation();
  const settings = useSettings();
  const agents = settings?.agents ?? [];
  const irisAgentEnabled = settings?.experimental.irisAgent ?? false;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t('layout.newSession')}
          className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
        <DropdownMenuLabel className="max-w-52 truncate">{t('layout.workspaceFallback', { name: label })}</DropdownMenuLabel>
        {irisAgentEnabled && (
          <DropdownMenuItem
            onClick={() => void openIrisAgent({ kind: 'workspace', path: workspacePath })}
          >
            {t('layout.openWith', { agent: t('settings.irisAgent') })}
          </DropdownMenuItem>
        )}
        <LauncherMenuItems
          agents={agents}
          onSelect={(agentId) => void openWorkspaceSession(workspacePath, agentId)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Join a project-relative workspace path onto the absolute project root. */
function absoluteWorkspacePath(root: string, path: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${sep}${path.split('/').join(sep)}`;
}

/**
 * Right-click menu on a workspace header — the default and peer workspaces
 * share it (平权). It gathers the hub's create gestures (session, document,
 * new peer workspace), its views (todos, document fold), and the folder's
 * file operations. No delete: removing a workspace is not a lens-tree gesture.
 */
function WorkspaceContextMenu({
  workspacePath,
  label,
  sectionsOpen,
  onToggleSections,
  children,
}: {
  workspacePath: string;
  label: string;
  sectionsOpen: boolean;
  onToggleSections: () => void;
  children: ReactNode;
}): JSX.Element {
  const actions = useContext(LensActionsContext);
  const { t } = useTranslation();
  const settings = useSettings();
  const { scope } = useProject();
  const agents = settings?.agents ?? [];
  const irisAgentEnabled = settings?.experimental.irisAgent ?? false;
  const hasLaunchers = irisAgentEnabled || agents.length > 0;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuLabel className="truncate">{label}</ContextMenuLabel>
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={!hasLaunchers}>
            <SquareTerminal /> {t('layout.newSession')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="max-h-80 w-56 overflow-y-auto">
            {irisAgentEnabled && (
              <ContextMenuItem
                onClick={() => void openIrisAgent({ kind: 'workspace', path: workspacePath })}
              >
                {t('layout.openWith', { agent: t('settings.irisAgent') })}
              </ContextMenuItem>
            )}
            {agents.map((agent) => (
              <ContextMenuItem
                key={agent.id}
                onClick={() => void openWorkspaceSession(workspacePath, agent.id)}
              >
                <span className="truncate">{t('layout.openWith', { agent: agent.label })}</span>
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <FilePlus /> {t('layout.newDocumentMenu')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {TYPE_ORDER.map((type) => {
              const { label: typeLabel, icon: Icon } = TYPE_META[type];
              return (
                <ContextMenuItem
                  key={type}
                  onClick={() => openCreateDialog({ workspacePath, type })}
                >
                  <Icon style={{ color: `var(--iris-type-${type}, currentColor)` }} /> {typeLabel}
                </ContextMenuItem>
              );
            })}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuItem onClick={actions.createWorkspace}>
          <FolderPlus /> {t('layout.newSubWorkspace')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          onClick={() => void projectStore.openTodos(workspacePath)}
        >
          <ListChecks /> {t('layout.workspaceTodos')}
        </ContextMenuItem>
        <ContextMenuItem onClick={onToggleSections}>
          {sectionsOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
          {sectionsOpen ? t('layout.collapseDocuments') : t('layout.expandDocuments')}
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() =>
            void projectStore.rescan({ force: true, reason: 'manual' }).catch(() => undefined)
          }
        >
          <RefreshCw /> {t('health.projectRescan')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => void writeClipboardText(workspacePath)}>
          <Copy /> {t('common.copyPath')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!scope}
          onClick={() =>
            scope && void writeClipboardText(absoluteWorkspacePath(scope.root, workspacePath))
          }
        >
          <Copy /> {t('layout.copyAbsolutePath')}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => void openProjectItem(workspacePath)}>
          <FolderOpen /> {t('layout.openFolder')}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => void revealProjectItem(workspacePath)}>
          <ExternalLink /> {t('common.reveal')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Hub session rows, listed directly under a workspace header (主页重设计 +
 * 平权): the left pane is the attention-scheduling panel, so a workspace's
 * terminals live here (above status/issue/…) with no section header. A click
 * stages that session in the full-width terminal. Empty → nothing.
 */
function WorkspaceSessionList({
  workspacePath,
}: {
  workspacePath: string;
}): JSX.Element | null {
  const { t } = useTranslation();
  const projections = useSessionProjections();
  const { view, scope } = useProject();
  const hubKey = workspaceAnchorKey(workspacePath);
  const selectedItemId = useSelectedSessionView(scope, hubKey);
  const hubSessions = projections.filter(
    (s) =>
      sessionProjectionAnchorKey(s.anchor) === hubKey,
  );
  if (hubSessions.length === 0) return null;
  const effectiveSelectedKey = selectedItemId ?? hubSessions.at(-1)?.key ?? null;
  const isThisHubView =
    workspacePath === DEFAULT_WORKSPACE_PATH
      ? view.kind === 'root'
      : view.kind === 'workspace' && view.path === workspacePath;

  return (
    <div>
      {hubSessions.map((s) => {
        const active = isThisHubView && effectiveSelectedKey === s.key;
        return (
          <ContextMenu key={s.key}>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                onClick={() => {
                  if (scope) sessionViewStore.select(scope, hubKey, s.key);
                  if (s.kind === 'terminal') void projectStore.activateSession(s.id);
                  else if (workspacePath === DEFAULT_WORKSPACE_PATH) void projectStore.selectRoot();
                  else void projectStore.selectWorkspace(workspacePath);
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm leading-tight',
                  active ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
                )}
                aria-label={
                  s.orphanedDocPath
                    ? `${s.title} — ${t('layout.orphanedSessionHint', { path: s.orphanedDocPath })}`
                    : s.title
                }
              >
                <SessionDot state={s.indicator} />
                <span className="truncate">{s.title}</span>
                {s.orphanedDocPath && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        className="flex shrink-0"
                        role="img"
                        aria-label={t('layout.orphanedSessionHint', { path: s.orphanedDocPath })}
                      >
                        <FileWarning className="h-3.5 w-3.5 text-[var(--rp-gold)]" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t('layout.orphanedSessionHint', { path: s.orphanedDocPath })}
                    </TooltipContent>
                  </Tooltip>
                )}
                {s.kind === 'iris-agent' && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground/60">Agent</span>}
              </button>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem
                className="text-destructive focus:text-destructive"
                onClick={() => void closeProjectedSession(s)}
              >
                {t('layout.closeSession')}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        );
      })}
    </div>
  );
}

/**
 * A workspace section — the default workspace and its peers are symmetric
 * (平权) and listed flat, one level, in the same column. The header is
 * `[chevron | name | +]`:
 *   - chevron folds this workspace's own content (hub sessions and document
 *     type sections).
 *   - the name stages this hub's terminal full-width (selectRoot/selectWorkspace).
 *   - + spawns a hub session (no FOCUS_DOC).
 *   - right-click opens WorkspaceContextMenu anywhere on the header row.
 * No indentation between workspaces (平铺); indentation exists only for
 * sections inside a type. Only one selection shadow at a time: a staged hub
 * session carries the highlight and the header stays plain; the header
 * highlights only when this hub view shows no session (the launch pad).
 * Orphaned sessions remain visible with a warning so an external document
 * deletion cannot hide work.
 */
function WorkspaceSection({ ws }: { ws: IrisWorkspace }): JSX.Element {
  const { t } = useTranslation();
  const { view, scope } = useProject();
  const prefs = useLeftPanePrefs(scope?.root ?? null);
  const projections = useSessionProjections();
  const { filter } = useLensPrefs();
  const isDefault = ws.isDefault;
  const workspacePath = ws.path;
  // While searching, a folded workspace with hits opens for the duration —
  // like types and sections do; the stored fold returns with an empty query.
  const sectionsOpen =
    (filter !== '' && workspaceHasFilterHit(ws, filter)) || (prefs.workspaces[workspacePath] ?? isDefault);
  const toggleSections = (): void => {
    if (scope) leftPanePrefs.setWorkspaceOpen(scope.root, workspacePath, isDefault, !sectionsOpen);
  };
  const byType = (type: DocType): IrisDoc[] => ws.docs.filter((d) => d.type === type);

  const isThisHubView = isDefault
    ? view.kind === 'root'
    : view.kind === 'workspace' && view.path === ws.path;
  const hubKey = workspaceAnchorKey(workspacePath);
  const selectedItemId = useSelectedSessionView(scope, hubKey);
  const hubSessions = projections.filter((session) => sessionProjectionAnchorKey(session.anchor) === hubKey);
  const effectiveSelectedKey = selectedItemId ?? hubSessions.at(-1)?.key ?? null;
  const hubSessionStaged = isThisHubView && hubSessions.some((session) => session.key === effectiveSelectedKey);
  const headerSelected = isThisHubView && !hubSessionStaged;
  const hubLabel = isDefault ? t('layout.projectRoot') : ws.name;

  return (
    <div>
      <WorkspaceContextMenu
        workspacePath={workspacePath}
        label={hubLabel}
        sectionsOpen={sectionsOpen}
        onToggleSections={toggleSections}
      >
        <div
          className={cn(
            'group/hub flex items-center gap-1 rounded-sm pr-1',
            headerSelected
              ? 'bg-accent text-accent-foreground'
              : 'hover:bg-muted data-[state=open]:bg-muted text-foreground',
          )}
        >
          <button
            type="button"
            aria-label={sectionsOpen ? t('layout.collapseDocuments') : t('layout.expandDocuments')}
            onClick={toggleSections}
            className="shrink-0 px-1 py-1.5 text-muted-foreground hover:text-foreground"
          >
            {sectionsOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            aria-label={isDefault ? t('layout.rootHubHint') : t('layout.workspaceHubHint')}
            onClick={() => selectHub(workspacePath)}
            className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-[13px] font-semibold"
          >
            {isDefault && <FolderRoot className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
            <span className="truncate">{ws.name}</span>
          </button>
          <NewWorkspaceSessionButton workspacePath={workspacePath} label={hubLabel} />
        </div>
      </WorkspaceContextMenu>
      {sectionsOpen && (
        <div className="space-y-2 pt-1">
          <WorkspaceSessionList workspacePath={workspacePath} />
          {TYPE_ORDER.map((type) => (
            <TypeSection
              key={type}
              type={type}
              docs={byType(type)}
              sections={ws.sections.filter((section) => section.type === type)}
              workspacePath={ws.path}
            />
          ))}
          <ExternalSection external={ws.external} />
        </div>
      )}
    </div>
  );
}

export function LensTree({ workspaces }: { workspaces: readonly IrisWorkspace[] }): JSX.Element {
  const { scope } = useProject();
  const { filter } = useLensPrefs();
  // A drag belongs to one project/view. Filtering changes the sibling set.
  useEffect(() => {
    endLensDrag();
    return endLensDrag;
  }, [scope?.root, scope?.generation, filter]);
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [renaming, setRenaming] = useState<SectionTarget | null>(null);
  const [deleting, setDeleting] = useState<SectionTarget | null>(null);
  const [creatingSection, setCreatingSection] = useState<SectionTarget | null>(null);
  const [actions] = useState<LensActions>(() => ({
    createWorkspace: () => setCreatingWorkspace(true),
    renameSection: (target) => setRenaming(target),
    deleteSection: (target) => setDeleting(target),
    createSection: (target) => setCreatingSection(target),
  }));
  return (
    <LensActionsContext.Provider value={actions}>
      <div className="space-y-2 px-1 py-1">
        <SelectedDocHiddenNotice workspaces={workspaces} />
        {workspaces.map((ws) => (
          <WorkspaceSection key={ws.path} ws={ws} />
        ))}
        <CreateWorkspaceDialog open={creatingWorkspace} onClose={() => setCreatingWorkspace(false)} />
        <RenameSectionDialog target={renaming} onClose={() => setRenaming(null)} />
        <DeleteSectionDialog target={deleting} onClose={() => setDeleting(null)} />
        <CreateSectionDialog target={creatingSection} onClose={() => setCreatingSection(null)} />
      </div>
    </LensActionsContext.Provider>
  );
}
