import { BookOpenTextIcon, ChevronDownIcon, ChevronUpIcon, GlobeIcon, Maximize2Icon, Minimize2Icon, ScrollTextIcon, SquareTerminalIcon } from "lucide-react";
import { type TabNode, type TabRenderProps, TabsetCollapseButton, TabsetMaximizeButton, type TabsetNode, Workspace, type WorkspaceClassNames } from "react-resizable-panels";
import { Guide } from "~/components/Guide";
import { MachineFailed, Unsupported } from "~/components/Notice";
import { Preview } from "~/components/Preview";
import { TerminalView } from "~/components/TerminalView";
import { buttonVariants } from "~/components/ui/button";
import { ResizableHandle } from "~/components/ui/resizable";
import { config } from "~/lib/config";
import { dock } from "~/lib/dock";
import { loadModel, saveModel, TOP, useStacked, type View } from "~/lib/layout";
import { useMachine } from "~/lib/machine";
import { cn } from "~/lib/utils";

const CLASS_NAMES: WorkspaceClassNames<View> = {
  tabset: "flex size-full flex-col bg-background",
  // Stacked, the guide is always alone in its panel, so a row with one tab would only take space from it.
  header: ({ id }) =>
    id === TOP
      ? "hidden"
      : cn(
          "flex h-9 shrink-0 items-stretch border-b bg-muted/40 max-md:h-10 data-[tabset-collapsed]:border-b-0",
          "has-[[data-orientation=vertical]]:h-full has-[[data-orientation=vertical]]:flex-col has-[[data-orientation=vertical]]:border-b-0",
        ),
  tabList: "flex min-w-0 flex-1 items-stretch overflow-auto [scrollbar-width:none] data-[orientation=vertical]:flex-col",
  tab: cn(
    "relative flex shrink-0 cursor-default items-center gap-1.5 px-3 text-sm whitespace-nowrap text-muted-foreground outline-none select-none",
    "hover:text-foreground aria-selected:text-foreground focus-visible:bg-accent [&_svg]:size-3.5 [&_svg]:shrink-0",
    "after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full aria-selected:after:bg-foreground",
  ),
  toolbar: "flex items-center gap-0.5 p-1 pointer-coarse:[&>button]:size-8",
  tabPanels: "min-h-0 flex-1",
  tabContent: "size-full",
  dropIndicator: "pointer-events-none rounded-md border-2 border-ring bg-ring/15 transition-[inset,opacity] duration-150 motion-reduce:transition-none",
  dragPreview: "flex items-center gap-1.5 rounded-md border bg-popover px-2.5 py-1 text-sm text-popover-foreground shadow-md [&_svg]:size-3.5",
};

// The collapse button carries aria-expanded, which the ghost variant shows as a pressed menu trigger.
const toolButton = cn(
  buttonVariants({ variant: "ghost", size: "icon-xs" }),
  "text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted aria-expanded:hover:text-foreground",
);

function TabIcon({ view }: { view: View }) {
  if (view.kind === "guide") return <BookOpenTextIcon />;
  if (view.kind === "app") return <GlobeIcon />;
  return config.terminals[view.index].readOnly ? <ScrollTextIcon /> : <SquareTerminalIcon />;
}

function DockTab({ tab, props }: { tab: TabNode<View>; props: TabRenderProps }) {
  const open = props["aria-selected"] && !props["data-tabset-collapsed"];
  // The library collapses a panel when its selected tab is clicked, so tapping Shell to go to the shell would hide it.
  const inert = useStacked() && open;
  return (
    <div {...(inert ? { ...props, onClick: undefined } : props)}>
      <TabIcon view={tab.data} />
      {tab.title}
    </div>
  );
}

const renderTab = (tab: TabNode<View>, props: TabRenderProps) => <DockTab tab={tab} props={props} />;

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

/** Stacked, the bar is as tall as a finger needs and has the color of the tabs under it, so the lower panel looks like a sheet to pull up or down. */
function DockSeparator() {
  if (!useStacked()) return <ResizableHandle />;
  return <ResizableHandle withHandle className="border-t bg-muted/40 aria-[orientation=horizontal]:h-4 [&>div]:h-9 [&>div]:bg-muted-foreground/40" />;
}

function renderEmptyTabset() {
  return <div className="grid h-full place-items-center p-4 text-sm text-muted-foreground">Drag a tab here</div>;
}

function TerminalTab({ index }: { index: number }) {
  const { vm, phase, error, unsupported } = useMachine();
  if (unsupported) return <Unsupported problems={unsupported} className="bg-terminal" />;
  if (phase === "fault" && !vm) return <MachineFailed error={error} className="bg-terminal" />;
  const { command, readOnly } = config.terminals[index];
  return vm ? <TerminalView vm={vm} index={index} command={command} readOnly={readOnly} /> : <div className="h-full bg-terminal" />;
}

function renderTabContent(tab: TabNode<View>) {
  const view = tab.data;
  if (view.kind === "guide") return <Guide />;
  if (view.kind === "terminal") return <TerminalTab index={view.index} />;
  return config.app && <Preview app={config.app} />;
}

const initialModel = loadModel();

export function Dock() {
  return (
    <Workspace<View>
      id="demoer-dock"
      className="min-h-0"
      workspaceRef={dock}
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
      renderSeparator={() => <DockSeparator />}
      renderEmptyTabset={renderEmptyTabset}
    />
  );
}
