/**
 * Window layout:
 *   left   — workspace navigation
 *   middle — collection or document editor
 *   right  — sessions for the selected document or workspace
 *
 * Outside a document collection browser, the LEFT pane lives in ONE stable
 * outer panel group (autoSaveId
 * "iris-shell") that never remounts on a view switch — otherwise每切一次
 * view.kind 就换一整个 PanelGroup，左栏被迫套用那个组自己的宽度，点终端条
 * （root 视图）左宽就会跳（react-resizable-panels 按「autoSaveId + 面板集合」
 * 分别存布局，同名 autoSaveId 也不共享；issue 2026-11-25-左右栏bug）。Only the RIGHT area's content swaps by view:
 * full-width terminal (root), editor+terminal split (doc), or a full-width
 * manager (todos). A document collection is a separate two-pane shell
 * so the global tree and terminal do not compete with its list and editor.
 *
 * Visual style is a setting (appearance.paneStyle, issue 2026-10-22-优化界面):
 *   - 'cards'   draws three equal rounded cards on the bg-card backdrop;
 *   - 'layered' puts every view on one base sheet (bg-shell, shared with the
 *     title bar) — tree / document / list columns split by a hairline, and
 *     only the detail column (the terminal, or the document beside a
 *     collection list) raised;
 *   - 'columns' (issue 2026-12-09-实现新的布局方式) keeps the title row but
 *     splits it across the columns: the leftmost column leads with the app
 *     identity + project crumb, the rightmost ends with the global actions and
 *     caption buttons, and the middle column has no title segment — its
 *     document header is the first row. All three columns are flush and
 *     full-height with one always-visible 1px seam in each gap, so the seams
 *     run through the title row to the window's top edge. The left/right
 *     columns therefore keep their own header rows as the SECOND row;
 *   - 'floating' (issue 2026-12-11-实现新新的布局方式2) is layered with the
 *     WHOLE right area (document + terminal, or the todo list) raised as one
 *     sheet: no divider beside the left pane (the sheet's border is the
 *     handle) and a hairline between document and terminal inside it. The
 *     collection browser keeps the layered framing there.
 *
 * The class decisions live in lib/pane-layout.ts, not in this file, so each
 * style stays independently testable.
 */
import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@renderer/components/ui/resizable';
import { LeftPane } from '@renderer/components/layout/LeftPane';
import { MiddlePane } from '@renderer/components/layout/MiddlePane';
import { RightPane } from '@renderer/components/layout/RightPane';
import { LeftTitleSegment, RightTitleSegment } from '@renderer/components/layout/TitleBar';
import { DocView } from '@renderer/components/doc/DocView';
import { Button } from '@renderer/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@renderer/components/ui/tooltip';
import { cn } from '@renderer/lib/utils';
import {
  backdropClass,
  paneFrameInnerClass,
  paneFrameOuterClass,
  rightAreaInnerClass,
  rightAreaOuterClass,
  seamProps,
  type PaneColumnEdge,
  type PaneRole,
  type SeamLane,
} from '@renderer/lib/pane-layout';
import { projectStore, useProject, type MiddleView } from '@renderer/stores/project-store';
import { usePaneStyle } from '@renderer/stores/settings-store';
import type { PaneStyle } from '@shared/types';
import {  } from '@shared/layout';

function PaneViewport({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div
      data-pane-viewport
      className={cn('h-full min-h-0 min-w-0 overflow-hidden', className)}
    >
      {children}
    </div>
  );
}

/** One column's visual frame (settings: appearance.paneStyle).
 *  - 'cards': every column is an equal rounded card on the bg-card backdrop.
 *  - 'layered': 'flat' columns sit directly on the shared base sheet; the
 *    'raised' column is inset from the window edges on top / right / bottom,
 *    flush toward the resize lane on the left.
 *  - 'columns': one flat background surface, flush to every edge.
 *  All styles and both roles render the SAME element tree — only classes
 *  change — so toggling the setting or a column's role never remounts a live
 *  terminal inside. */
function PaneFrame({
  paneStyle,
  role,
  edge,
  cardClassName = 'rounded-lg',
  children,
}: {
  paneStyle: PaneStyle;
  role: PaneRole;
  edge?: PaneColumnEdge | undefined;
  cardClassName?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className={paneFrameOuterClass(paneStyle, role)}>
      <div className={paneFrameInnerClass(paneStyle, role, cardClassName, edge)}>
        {children}
      </div>
    </div>
  );
}

/** One column: its frame plus — in the 'columns' style — the title-row
 *  segment this column owns (leftmost = identity, rightmost = caption
 *  buttons; the middle column gets none). The wrapper and both segment slots
 *  render on every style — the slots return null outside 'columns' — so
 *  toggling the setting never remounts live content inside. */
function PaneColumn({
  paneStyle,
  role,
  edge,
  cardClassName = 'rounded-lg',
  children,
}: {
  paneStyle: PaneStyle;
  role: PaneRole;
  edge?: PaneColumnEdge;
  cardClassName?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <PaneFrame paneStyle={paneStyle} role={role} edge={edge} cardClassName={cardClassName}>
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        {edge === 'left' && <LeftTitleSegment />}
        {edge === 'right' && <RightTitleSegment />}
        <div className="min-h-0 min-w-0 flex-1">{children}</div>
      </div>
    </PaneFrame>
  );
}

/** Resize handle between two columns. In the layered style two flat columns
 *  share the base sheet and need a visible hairline; next to a raised column
 *  there is no divider at all — the raised frame's left border IS the handle
 *  (issue 2026-11-30-取消分层模式右边的分割线). Between cards the gutter
 *  separates them and the default hover hairline stays. The columns style
 *  keeps one always-visible hairline in every gap. */
function Seam({
  paneStyle,
  bothFlat,
  lane = 'outer',
}: {
  paneStyle: PaneStyle;
  bothFlat: boolean;
  lane?: SeamLane;
}): JSX.Element {
  const { edge, className } = seamProps(paneStyle, bothFlat, lane);
  return <ResizableHandle edge={edge} className={className} />;
}

/** The right area — its content depends on the view, but the left pane's
 *  width never does (the left lives in the stable outer group).
 *
 *  The outer "shell-right" panel draws NO frame of its own: every visible
 *  column inside it gets its own PaneFrame, sitting directly on the same
 *  backdrop as the left pane. (Wrapping the whole right area in one card — as
 *  the pre-2026-09 nesting did — made the left|middle gap the outer backdrop
 *  but the middle|right gap the inner card's colour; see issue
 *  2026-09-11-卡片式UI.) So nesting the editor/terminal split here looks the
 *  same as one flat three-column group while keeping one left-pane width. */
function RightArea({
  view,
  paneStyle,
}: {
  view: MiddleView;
  paneStyle: PaneStyle;
}): JSX.Element {
  // The todo manager stays flat on the sheet like any other list. It is the
  // right-hand column of its view, so it carries the caption buttons.
  if (view.kind === 'todos') {
    return (
      <PaneColumn paneStyle={paneStyle} role="flat" edge="right">
        <MiddlePane />
      </PaneColumn>
    );
  }

  // Doc (editor + terminal split) and hub (terminal-only) views share ONE
  // panel group with a STABLE terminal panel. The editor panel only renders
  // for doc view and comes BEFORE the terminal in the child list, so the
  // terminal panel (and the PaneFrame + RightPane inside it) keeps the same
  // tree position either way: a doc↔hub switch never tears down the live
  // xterm. Both panels carry an explicit id/order because the editor is
  // conditionally rendered; react-resizable-panels then remembers the
  // editor:terminal ratio under "iris-doc-split" separately from the
  // terminal-only layout.
  const isDoc = view.kind === 'doc';
  return (
    <ResizablePanelGroup direction="horizontal" autoSaveId="iris-doc-split">
      {isDoc && (
        <>
          <ResizablePanel id="doc-editor" order={1} defaultSize={64} minSize={30} className="p-0">
            <PaneColumn paneStyle={paneStyle} role="flat" edge="middle">
              <MiddlePane />
            </PaneColumn>
          </ResizablePanel>
          <Seam paneStyle={paneStyle} bothFlat={false} lane="inner" />
        </>
      )}
      <ResizablePanel id="doc-terminal" order={2} defaultSize={isDoc ? 36 : 100} minSize={24} className="p-0">
        <PaneColumn paneStyle={paneStyle} role="raised" edge="right">
          <RightPane />
        </PaneColumn>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

function DocumentCollectionShell({ paneStyle }: { paneStyle: PaneStyle }): JSX.Element {
  const { t } = useTranslation();
  const returnToMain = (): void => {
    const view = projectStore.get().view;
    if (view.kind !== 'collection') return;
    const entryType = view.returnEntry.type;
    const entryWorkspace = view.returnEntry.workspacePath;
    void projectStore.leaveCollection().then((left) => {
      if (!left) return;
      requestAnimationFrame(() => {
        const entries = document.querySelectorAll<HTMLButtonElement>(
          '[data-collection-entry-type]',
        );
        for (const entry of entries) {
          if (
            entry.dataset.collectionEntryType === entryType &&
            entry.dataset.collectionEntryWorkspace === entryWorkspace
          ) {
            entry.focus();
            break;
          }
        }
      });
    });
  };
  return (
    <ResizablePanelGroup
      direction="horizontal"
      autoSaveId="iris-document-collection"
      className={cn('min-w-0 overflow-hidden', backdropClass(paneStyle))}
    >
      <ResizablePanel id="collection-list" order={1} defaultSize={40} minSize={28} maxSize={58} className="overflow-hidden">
        <PaneColumn paneStyle={paneStyle} role="flat" edge="left" cardClassName="rounded-xl">
          <PaneViewport className="relative pr-1">
            <MiddlePane />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  className="absolute bottom-3 left-3 z-20 h-8 w-8 shadow-sm"
                  aria-label={t('collection.backToMain')}
                  onClick={returnToMain}
                >
                  <ArrowLeft className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">{t('collection.backToMain')}</TooltipContent>
            </Tooltip>
          </PaneViewport>
        </PaneColumn>
      </ResizablePanel>
      <Seam paneStyle={paneStyle} bothFlat={false} />
      <ResizablePanel id="collection-document" order={2} defaultSize={60} minSize={38} className="overflow-hidden">
        <PaneColumn paneStyle={paneStyle} role="raised" edge="right" cardClassName="rounded-xl">
          <PaneViewport>
            <DocView />
          </PaneViewport>
        </PaneColumn>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

export function ThreePane(): JSX.Element {
  const { view } = useProject();
  const paneStyle = usePaneStyle();

  if (view.kind === 'collection') {
    // The collection browser is already "flat list + raised detail"; the
    // floating style frames it exactly like layered.
    const collectionStyle = paneStyle === 'floating' ? 'layered' : paneStyle;
    return <DocumentCollectionShell paneStyle={collectionStyle} />;
  }

  // ONE outer group for every main view (doc / hub / todos): the left panel
  // keeps its tree position and its single saved width across view switches
  // (issue 2026-11-25-左右栏bug). In the layered style the seam next to the
  // left pane is a hairline when the first right-hand column is flat (the doc
  // editor or the todo list) and the terminal's own border when it is the
  // raised hub terminal.
  const leftSeamFlat = view.kind === 'doc' || view.kind === 'todos';
  return (
    <ResizablePanelGroup direction="horizontal" autoSaveId="iris-shell" className={backdropClass(paneStyle)}>
      <ResizablePanel id="shell-left" order={1} defaultSize={25} minSize={12} maxSize={40} className="p-0">
        <PaneColumn paneStyle={paneStyle} role="flat" edge="left">
          <LeftPane />
        </PaneColumn>
      </ResizablePanel>
      <Seam paneStyle={paneStyle} bothFlat={leftSeamFlat} />
      <ResizablePanel id="shell-right" order={2} defaultSize={75} minSize={30} className="p-0">
        {/* Rendered on every style (classes only change) so toggling the
            floating sheet never remounts the live terminal inside. */}
        <div className={rightAreaOuterClass(paneStyle)}>
          <div className={rightAreaInnerClass(paneStyle)}>
            <RightArea view={view} paneStyle={paneStyle} />
          </div>
        </div>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
