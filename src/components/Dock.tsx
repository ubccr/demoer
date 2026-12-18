import { BookOpenTextIcon, ChevronDownIcon, ChevronUpIcon, GlobeIcon, Maximize2Icon, Minimize2Icon, ScrollTextIcon, SquareTerminalIcon } from "lucide-react";
import type { Ref } from "react";
import {
  type TabNode,
  type TabRenderProps,
  TabsetCollapseButton,
  TabsetMaximizeButton,
  type TabsetNode,
  Workspace,
  type WorkspaceClassNames,
  type WorkspaceImperativeHandle,
} from "react-resizable-panels";
import { Guide } from "~/components/Guide";
import { Preview } from "~/components/Preview";
import { TerminalView } from "~/components/TerminalView";
import { buttonVariants } from "~/components/ui/button";
import { ResizableHandle } from "~/components/ui/resizable";
import { config } from "~/lib/config";
import { loadModel, saveModel, type View } from "~/lib/layout";
import { useMachine } from "~/lib/machine";
import { cn } from "~/lib/utils";

const CLASS_NAMES: WorkspaceClassNames<View> = {
  tabset: "flex size-full flex-col bg-background",
  header: cn(
    "flex h-9 shrink-0 items-stretch border-b bg-muted/40 data-[tabset-collapsed]:border-b-0",
    "has-[[data-orientation=vertical]]:h-full has-[[data-orientation=vertical]]:flex-col has-[[data-orientation=vertical]]:border-b-0",
  ),
  tabList: "flex min-w-0 flex-1 items-stretch overflow-auto [scrollbar-width:none] data-[orientation=vertical]:flex-col",
  tab: cn(
    "relative flex shrink-0 cursor-default items-center gap-1.5 px-3 text-sm whitespace-nowrap text-muted-foreground outline-none select-none",
    "hover:text-foreground aria-selected:text-foreground focus-visible:bg-accent [&_svg]:size-3.5 [&_svg]:shrink-0",
    "after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full aria-selected:after:bg-foreground",
  ),
  toolbar: "flex items-center gap-0.5 p-1",
  tabPanels: "min-h-0 flex-1",
  tabContent: "size-full",
  dropIndicator: "pointer-events-none rounded-md border-2 border-ring bg-ring/15 transition-[inset,opacity] duration-150 motion-reduce:transition-none",
  dragPreview: "flex items-center gap-1.5 rounded-md border bg-popover px-2.5 py-1 text-sm text-popover-foreground shadow-md [&_svg]:size-3.5",
};

// The collapse button carries aria-expanded, which the ghost variant shows as a pressed menu trigger.
const toolButton = cn(buttonVariants({ variant: "ghost", size: "icon-xs" }), "text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted aria-expanded:hover:text-foreground");

function TabIcon({ view }: { view: View }) {
  if (view.kind === "guide") return <BookOpenTextIcon />;
  if (view.kind === "app") return <GlobeIcon />;
  return config.terminals[view.index].readOnly ? <ScrollTextIcon /> : <SquareTerminalIcon />;
}

function renderTab(tab: TabNode<View>, props: TabRenderProps) {
  return (
    <div {...props}>
      <TabIcon view={tab.data} />
      {tab.title}
    </div>
  );
}

function renderDragPreview(tab: TabNode<View>) {
  return (
    <>
      <TabIcon view={tab.data} />
      {tab.title}
    </>
  );
}

function renderToolbar(tabset: TabsetNode<View>) {
  return (
    <>
      {tabset.collapsible && (
        <TabsetCollapseButton className={toolButton} title={({ isCollapsed }) => (isCollapsed ? "Show panel" : "Hide panel")}>
          {({ isCollapsed }) => (isCollapsed ? <ChevronUpIcon /> : <ChevronDownIcon />)}
        </TabsetCollapseButton>
      )}
      <TabsetMaximizeButton className={toolButton} title={({ isMaximized }) => (isMaximized ? "Restore" : "Maximize")}>
        {({ isMaximized }) => (isMaximized ? <Minimize2Icon /> : <Maximize2Icon />)}
      </TabsetMaximizeButton>
    </>
  );
}

function renderEmptyTabset() {
  return <div className="grid h-full place-items-center p-4 text-sm text-muted-foreground">Drag a tab here</div>;
}

function TerminalTab({ index }: { index: number }) {
  const { vm, unsupported } = useMachine();
  if (unsupported) return <Unsupported problems={unsupported} />;
  const { command, readOnly } = config.terminals[index];
  return vm ? <TerminalView vm={vm} command={command} readOnly={readOnly} /> : <div className="h-full bg-terminal" />;
}

function renderTabContent(tab: TabNode<View>) {
  const view = tab.data;
  if (view.kind === "guide") return <Guide />;
  if (view.kind === "terminal") return <TerminalTab index={view.index} />;
  return config.app && <Preview app={config.app} />;
}

const initialModel = loadModel();

export function Dock({ dockRef }: { dockRef: Ref<WorkspaceImperativeHandle<View> | null> }) {
  return (
    <Workspace<View>
      id="demoer-dock"
      className="min-h-0"
      workspaceRef={dockRef}
      defaultModel={initialModel}
      onModelChanged={saveModel}
      classNames={CLASS_NAMES}
      hiddenTabBehavior="keep-mounted"
      tabRemovalSelectionBehavior="recent"
      tabsetMinWidth="240px"
      tabsetMinHeight="96px"
      renderTab={renderTab}
      renderDragPreview={renderDragPreview}
      renderTabContent={renderTabContent}
      renderTabsetToolbar={renderToolbar}
      renderSeparator={() => <ResizableHandle />}
      renderEmptyTabset={renderEmptyTabset}
    />
  );
}

export function Unsupported({ problems }: { problems: string[] }) {
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="max-w-md space-y-2 text-center">
        <h2 className="font-semibold">This browser can't run the demo</h2>
        <p className="text-sm text-muted-foreground">
          The demo runs a Linux machine in the page, which needs WebAssembly JSPI: Chrome or Edge 137, Firefox 153, or Safari 27 and later, on a desktop
          computer.
        </p>
        <p className="text-xs text-muted-foreground">{problems.join("; ")}</p>
      </div>
    </div>
  );
}
