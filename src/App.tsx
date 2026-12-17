import { RotateCcwIcon } from "lucide-react";
import { useDefaultLayout } from "react-resizable-panels";
import { Guide } from "~/components/Guide";
import { Workspace } from "~/components/Workspace";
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
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "~/components/ui/resizable";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { config } from "~/lib/config";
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
  const { phase, status, vm, unsupported } = useMachine();
  const narrow = useMediaQuery("(max-width: 900px)");
  const layout = useDefaultLayout({ id: "demoer-split", storage: localStorage });

  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)]">
      <header className="flex items-center gap-3 border-b px-4 py-2.5">
        <h1 className="text-base font-semibold tracking-tight">{config.title}</h1>
        <Badge variant="outline" className="gap-1.5">
          <span className={cn("size-1.5 rounded-full", PHASE_DOT[phase])} />
          {PHASE_TEXT[phase]}
        </Badge>
        <span className="truncate text-sm text-muted-foreground">{status}</span>
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="outline" size="sm" className="ms-auto" disabled={!vm} />}>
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
      </header>

      <ResizablePanelGroup
        key={narrow ? "stacked" : "side"}
        orientation={narrow ? "vertical" : "horizontal"}
        defaultLayout={narrow ? undefined : layout.defaultLayout}
        onLayoutChanged={narrow ? undefined : layout.onLayoutChanged}
      >
        <ResizablePanel id="guide" defaultSize="40" minSize="20">
          <Guide />
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="workspace" minSize="25">
          {unsupported ? <Unsupported problems={unsupported} /> : <Workspace />}
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

function Unsupported({ problems }: { problems: string[] }) {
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
