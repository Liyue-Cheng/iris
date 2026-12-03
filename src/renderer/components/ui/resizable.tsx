import { GripVertical } from 'lucide-react';
import * as ResizablePrimitive from 'react-resizable-panels';

import { cn } from '@renderer/lib/utils';

const ResizablePanelGroup = ({
  className,
  ...props
}: React.ComponentProps<typeof ResizablePrimitive.PanelGroup>) => (
  <ResizablePrimitive.PanelGroup
    className={cn('flex h-full w-full data-[panel-group-direction=vertical]:flex-col', className)}
    {...props}
  />
);

const ResizablePanel = ResizablePrimitive.Panel;

/** Horizontal-only "edge" handle: draws nothing at all. It is 7px wide but
 *  pulls the next panel 3px back over itself (net lane stays 4px, like the
 *  default handle), so its hit area straddles the lane AND the next column's
 *  left border; z-10 keeps it above that column. No hover / drag / focus
 *  highlight — those flickered, and the column resizing is feedback enough.
 *  Used in the layered pane style, where the raised column's left border is
 *  the drag handle (issue 2026-11-30-取消分层模式右边的分割线). */
const EDGE_HANDLE_CLASS = 'relative z-10 -mr-[3px] flex w-[7px] shrink-0 focus-visible:outline-none';

const ResizableHandle = ({
  withHandle,
  edge,
  className,
  hitAreaMargins = { coarse: 0, fine: 0 },
  ...props
}: React.ComponentProps<typeof ResizablePrimitive.PanelResizeHandle> & {
  withHandle?: boolean;
  /** Use the next column's left border as the handle (see EDGE_HANDLE_CLASS). */
  edge?: boolean;
}) => (
  <ResizablePrimitive.PanelResizeHandle
    hitAreaMargins={hitAreaMargins}
    className={edge ? cn(EDGE_HANDLE_CLASS, className) : cn(
      // Keep hit detection inside a dedicated divider lane so it cannot
      // overlap an adjacent scrollbar. The visible divider stays one pixel.
      'relative flex w-1 shrink-0 items-center justify-center after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-transparent after:transition-colors hover:after:bg-border data-[resize-handle-active]:after:bg-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-offset-1 data-[panel-group-direction=vertical]:h-1 data-[panel-group-direction=vertical]:w-full data-[panel-group-direction=vertical]:after:inset-y-auto data-[panel-group-direction=vertical]:after:left-0 data-[panel-group-direction=vertical]:after:top-1/2 data-[panel-group-direction=vertical]:after:h-px data-[panel-group-direction=vertical]:after:w-full data-[panel-group-direction=vertical]:after:-translate-y-1/2 data-[panel-group-direction=vertical]:after:translate-x-0 [&[data-panel-group-direction=vertical]>div]:rotate-90',
      className,
    )}
    {...props}
  >
    {withHandle && (
      <div className="z-10 flex h-4 w-3 items-center justify-center rounded-sm border bg-border">
        <GripVertical className="h-2.5 w-2.5" />
      </div>
    )}
  </ResizablePrimitive.PanelResizeHandle>
);

export { ResizablePanelGroup, ResizablePanel, ResizableHandle };
