import {
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize2,
  IconLayoutSidebarRightCollapse,
  IconLayoutSidebarRightExpand,
} from "@tabler/icons-react";
import { type ReactNode, useEffect, useRef } from "react";
import { type Layout, useGroupRef } from "react-resizable-panels";
import { Button } from "#web/components/ui/button.tsx";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "#web/components/ui/resizable.tsx";
import {
  WorkspacePanelTabs,
  type WorkspacePanelTabsProps,
} from "#web/features/workspace-panel/components/workspace-panel-tabs.tsx";
import {
  useWorkspacePanel,
  WorkspacePanelProvider,
} from "#web/features/workspace-panel/workspace-panel-provider.tsx";
import { WorkspacePanelSessions } from "#web/features/workspace-panel/workspace-panel-sessions.tsx";
import {
  fitWorkspace,
  widthLimits,
} from "#web/features/workspace-panel/workspace-panel-state.ts";

function Group({ children }: { readonly children: ReactNode }) {
  const { dispatch, panelId, state, setLayout } = useWorkspacePanel();
  const groupRef = useGroupRef();
  const elementRef = useRef<HTMLDivElement>(null);
  const applied = useRef<Layout>({});
  const expanded = state.open && state.expanded === true;
  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const width = panelsWidth(element);
        const group = groupRef.current;
        if (width === 0 || !group) return;
        const rem = rootFontSize();
        const available =
          element.clientWidth / rem -
          widthLimits.sidebar.min -
          widthLimits.graph.min;
        setLayout(
          available < widthLimits.panel.min
            ? "single"
            : available < widthLimits.panel.initial
              ? "compact"
              : "wide",
        );
        const fit = fitWorkspace({
          width,
          rem,
          widths: state.widths,
          open: state.open,
          expanded,
        });
        const sidebar = (fit.sidebar / width) * 100;
        const panel = (fit.panel / width) * 100;
        applied.current = group.setLayout({
          branches: sidebar,
          workspace: expanded ? 0 : 100 - sidebar - panel,
          ...(state.open
            ? { [panelId]: expanded ? 100 - sidebar : panel }
            : {}),
        });
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [expanded, groupRef, panelId, setLayout, state.open, state.widths]);
  return (
    <ResizablePanelGroup
      className="h-full min-h-0"
      elementRef={elementRef}
      groupRef={groupRef}
      orientation="horizontal"
      onLayoutChanged={(layout, { isUserInteraction }) => {
        const element = elementRef.current;
        const previous = applied.current;
        applied.current = layout;
        if (!isUserInteraction || expanded || !element) return;
        const pixels = panelsWidth(element) / rootFontSize();
        const total = Object.values(layout).reduce((sum, size) => sum + size);
        const dragged = (id: string, saved: number) => {
          const size = layout[id];
          const before = previous[id];
          return size === undefined ||
            before === undefined ||
            Math.abs(size - before) < 0.01
            ? saved
            : (size / total) * pixels;
        };
        dispatch({
          type: "resize",
          widths: {
            sidebar: dragged("branches", state.widths.sidebar),
            panel: dragged(panelId, state.widths.panel),
          },
        });
      }}
    >
      {children}
    </ResizablePanelGroup>
  );
}

function panelsWidth(group: HTMLElement) {
  let width = 0;
  for (const child of group.children)
    if (child instanceof HTMLElement && child.hasAttribute("data-panel"))
      width += child.offsetWidth;
  return width;
}

function rootFontSize() {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

function Sidebar({ children }: { readonly children?: ReactNode }) {
  const { sidebar } = widthLimits;
  return (
    <>
      <ResizablePanel
        defaultSize={`${sidebar.initial}rem`}
        groupResizeBehavior="preserve-pixel-size"
        id="branches"
        maxSize={`${sidebar.max}rem`}
        minSize={`${sidebar.min}rem`}
      >
        {children}
      </ResizablePanel>
      <ResizableHandle
        aria-label="Resize branches sidebar"
        className="z-10 bg-transparent after:w-2 focus-visible:ring-primary/40"
      />
    </>
  );
}

function Controls({
  uncommitted,
  children,
}: {
  readonly uncommitted?: boolean;
  readonly children?: ReactNode;
}) {
  const panel = useWorkspacePanel();
  const { open, expanded } = panel.state;
  return (
    <div className="fixed top-0 right-0 z-30 flex h-12 items-center gap-0.5 pr-2">
      {open && !panel.single ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={expanded ? "Restore side panel" : "Expand side panel"}
          aria-pressed={expanded === true}
          onClick={() =>
            panel.dispatch({ type: "expand", expanded: !expanded })
          }
        >
          {expanded ? (
            <IconArrowsDiagonalMinimize2 aria-hidden="true" />
          ) : (
            <IconArrowsDiagonal aria-hidden="true" />
          )}
        </Button>
      ) : null}
      {children}
      <Button
        aria-label={
          open
            ? "Hide side panel"
            : uncommitted
              ? "Show side panel, uncommitted changes"
              : "Show side panel"
        }
        aria-expanded={open}
        variant="ghost"
        size="icon-sm"
        className="relative border-0 bg-transparent shadow-none aria-expanded:bg-transparent"
        onClick={() => panel.dispatch({ type: "visibility", open: !open })}
      >
        {!open && uncommitted ? (
          <span className="absolute top-1 right-1 size-2 rounded-full bg-primary ring-2 ring-repository" />
        ) : null}
        {open ? (
          <IconLayoutSidebarRightCollapse aria-hidden="true" />
        ) : (
          <IconLayoutSidebarRightExpand aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}

function Main({
  children,
}: {
  readonly children: (visible: boolean) => ReactNode;
}) {
  const { state } = useWorkspacePanel();
  const visible = !(state.open && state.expanded);
  return (
    <ResizablePanel
      id="workspace"
      minSize={`${widthLimits.graph.min}rem`}
      collapsible={!visible}
      collapsedSize={0}
    >
      <div
        className="h-full min-w-0 overflow-hidden"
        inert={!visible}
        aria-hidden={!visible}
      >
        {children(visible)}
      </div>
    </ResizablePanel>
  );
}

function Pane(props: WorkspacePanelTabsProps) {
  const { state, panelId } = useWorkspacePanel();
  if (!state.open) return null;
  return (
    <>
      {!state.expanded ? (
        <ResizableHandle
          aria-label="Resize side panel"
          className="z-10 bg-transparent after:w-2 focus-visible:ring-primary/40"
        />
      ) : null}
      <ResizablePanel
        id={panelId}
        defaultSize={`${widthLimits.panel.initial}rem`}
        groupResizeBehavior="preserve-pixel-size"
        minSize={`${widthLimits.panel.min}rem`}
      >
        <aside
          aria-label="Side panel"
          className="h-full min-h-0 border-border border-l"
        >
          <WorkspacePanelTabs {...props} />
        </aside>
      </ResizablePanel>
    </>
  );
}

export const WorkspacePanel = {
  Sessions: WorkspacePanelSessions,
  Provider: WorkspacePanelProvider,
  Group,
  Sidebar,
  Controls,
  Pane,
  Main,
};
