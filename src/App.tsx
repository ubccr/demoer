import { ArrowLeftRightIcon, LayoutPanelLeftIcon, PanelBottomIcon, RotateCcwIcon, Undo2Icon } from "lucide-react";
import { type RefObject } from "react";
import { useWorkspaceRef, type WorkspaceImperativeHandle } from "react-resizable-panels";
import { About } from "~/components/About";
import { Dock } from "~/components/Dock";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { config } from "~/lib/config";
import { BOTTOM, defaultModel, findTabset, swapSides, type View } from "~/lib/layout";
import { type Phase, reset, useMachine } from "~/lib/machine";
import { cn } from "~/lib/utils";

const PHASE_TEXT: Record<Phase, string> = { off: "Off", busy: "Booting", on: "Running", fault: "Error" };
const PHASE_DOT: Record<Phase, string> = {
  off: "bg-muted-foreground",
  busy: "bg-amber-500 motion-safe:animate-pulse",
  on: "bg-emerald-500",
  fault: "bg-destructive",
};

export function App() {
  const { phase, status, vm } = useMachine();
  const dock = useWorkspaceRef<View>();

  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)]">
      <header className="flex items-center gap-3 border-b px-4 py-2.5">
        <h1 className="text-base font-semibold tracking-tight">{config.title}</h1>
        <Badge variant="outline" className="gap-1.5">
          <span className={cn("size-1.5 rounded-full", PHASE_DOT[phase])} />
          {PHASE_TEXT[phase]}
        </Badge>
        <span className="truncate text-sm text-muted-foreground">{status}</span>
        <div className="ms-auto flex items-center gap-2">
          <About />
          <LayoutMenu dock={dock} />
          <AlertDialog>
            <AlertDialogTrigger render={<Button variant="outline" size="sm" disabled={!vm} />}>
              <RotateCcwIcon />
              Reset
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Reset the machine?</AlertDialogTitle>
                <AlertDialogDescription>Every change made in it is discarded, and it boots again from the image as built.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={reset}>
                  Reset
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </header>
      <Dock dockRef={dock} />
    </div>
  );
}

type DockRef = RefObject<WorkspaceImperativeHandle<View> | null>;

function LayoutMenu({ dock }: { dock: DockRef }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
        <LayoutPanelLeftIcon />
        Layout
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <LayoutItems dock={dock} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Rendered each time the menu opens, so it reads the layout as it is then. */
function LayoutItems({ dock }: { dock: DockRef }) {
  const workspace = dock.current;
  if (!workspace) return null;
  const bottom = findTabset(workspace.getModel().root, BOTTOM);
  const bottomHidden = bottom?.type === "tabset" && bottom.collapsed;

  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="font-normal text-muted-foreground">Drag a tab to move it beside, below or into another panel.</DropdownMenuLabel>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => workspace.setModel(swapSides(workspace.getModel()))}>
        <ArrowLeftRightIcon />
        Swap left and right
      </DropdownMenuItem>
      {bottom && (
        <DropdownMenuItem onClick={() => (bottomHidden ? workspace.expandTabset(BOTTOM) : workspace.collapseTabset(BOTTOM))}>
          <PanelBottomIcon />
          {bottomHidden ? "Show bottom panel" : "Hide bottom panel"}
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => workspace.setModel(defaultModel())}>
        <Undo2Icon />
        Reset layout
      </DropdownMenuItem>
    </>
  );
}
