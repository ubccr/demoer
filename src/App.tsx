import { ArrowLeftRightIcon, ChevronRightIcon, LayoutPanelLeftIcon, PanelBottomIcon, RotateCcwIcon, Undo2Icon } from "lucide-react";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { config } from "~/lib/config";
import { dock } from "~/lib/dock";
import { BOTTOM, defaultModel, findTabset, swapSides } from "~/lib/layout";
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
  const { phase, vm, unsupported } = useMachine();

  return (
    <div className="grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]">
      <header className="flex items-center gap-3 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-base tracking-tight">
          <Mark className="size-5 shrink-0" />
          <span className="text-muted-foreground max-sm:hidden">Demoer</span>
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground/60 max-sm:hidden" />
          <h1 className="truncate font-semibold">{config.title}</h1>
        </div>
        <Badge variant="outline" className="gap-1.5">
          <span className={cn("size-1.5 rounded-full", PHASE_DOT[phase])} />
          {PHASE_TEXT[phase]}
        </Badge>
        <div className="ms-auto flex items-center gap-2">
          <About />
          <LayoutMenu />
          <AlertDialog>
            <AlertDialogTrigger render={<Button variant="outline" size="sm" disabled={!vm && (phase !== "fault" || !!unsupported)} />}>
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
      <Dock />
    </div>
  );
}

/** Demoer's mark: a guide beside a screen with a cursor, as the page itself is laid out. */
function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true" className={className}>
      <rect x="1.75" y="2.75" width="16.5" height="14.5" rx="3" />
      <path d="M9 2.75h6.25a3 3 0 0 1 3 3v8.5a3 3 0 0 1-3 3H9z" fill="currentColor" />
      <path d="M4.5 7h2M4.5 10h2" />
      <path d="M11.75 13.25h3" className="stroke-background" />
    </svg>
  );
}

function LayoutMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
        <LayoutPanelLeftIcon />
        Layout
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <LayoutItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Rendered each time the menu opens, so it reads the layout as it is then. */
function LayoutItems() {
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
