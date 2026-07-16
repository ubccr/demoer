import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  RocketIcon,
  PlusIcon,
  Columns2Icon,
  PanelLeftCloseIcon,
  PanelLeftIcon,
  GripVerticalIcon,
  PartyPopperIcon,
  ChevronRightIcon,
  type LucideIcon,
} from "lucide-react";

// --- Annotated UI mockups -------------------------------------------------
// Small, self-contained facsimiles of demoer's chrome built from divs so they
// stay crisp and theme-aware. Non-essential chrome is dimmed and the one control
// being taught gets a pulsing glow + a short label, so the picture does the
// explaining instead of a paragraph.

// Pulsing primary glow (see @keyframes highlight-glow in styles.css).
const GLOW = "animate-highlight rounded-md";
// Everything that isn't the highlighted control is faded back.
const DIM = "opacity-80";
// A heavier fade for surrounding chrome that's only there for context.
const DIMMER = "opacity-15";

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-40 w-full select-none overflow-hidden rounded-lg border border-border bg-background text-[9px]">
      {children}
    </div>
  );
}

function Row({ className }: { className?: string }) {
  return (
    <div className={cn("h-3 rounded bg-muted-foreground/15", className)} />
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return <span className="font-medium text-primary">{children}</span>;
}

// A tutorial-list card row, like the Tutorials page. When highlighted it pops;
// otherwise it's dimmed to recede behind the highlighted one.
function TutorialRow({ highlight }: { highlight?: boolean }) {
  return (
    <div
      className={cn(
        "flex flex-1 items-center justify-between rounded-md border px-2 py-1.5",
        highlight
          ? cn("border-primary bg-primary/10", GLOW)
          : cn("border-border", DIM),
      )}
    >
      <div className="space-y-1">
        <div
          className={cn(
            "h-1.5 w-16 rounded",
            highlight ? "bg-primary/60" : "bg-muted-foreground/40",
          )}
        />
        <div className="h-1 w-10 rounded bg-muted-foreground/20" />
      </div>
      <ChevronRightIcon className="size-3 text-muted-foreground" />
    </div>
  );
}

function LaunchMock() {
  return (
    <Frame>
      <div className="flex h-full flex-col gap-2 p-3">
        <div className={cn("space-y-1", DIM)}>
          <div className="h-2.5 w-1/4 rounded bg-muted-foreground/40" />
          <div className="h-1.5 w-2/5 rounded bg-muted-foreground/20" />
        </div>
        <div className="space-y-1.5">
          <TutorialRow />
          <div className="flex items-center gap-2">
            <TutorialRow highlight />
            <Tag>← click one</Tag>
          </div>
          <TutorialRow />
        </div>
      </div>
    </Frame>
  );
}

// A single high-detail facsimile of the tutorial workspace — sidebar, control
// toolbar, tutorial pane with page nav, resizable handle, and terminal. Each
// section reuses it and only changes which control(s) glow; everything else is
// faded back so the highlighted piece pops.
type DiagramFocus = "terminal" | "layout" | "nav";

function WorkspaceDiagram({ focus }: { focus: DiagramFocus }) {
  const isTerminal = focus === "terminal";
  const isLayout = focus === "layout";
  const isNav = focus === "nav";

  // Toolbar/control button: glows when it's the focus, otherwise faded chrome.
  const ctl = (active: boolean) =>
    cn(
      "flex items-center gap-0.5 rounded px-1 py-0.5 font-medium",
      active
        ? cn("bg-primary/10 text-primary", GLOW)
        : cn("text-muted-foreground", DIMMER),
    );

  return (
    <Frame>
      <div className="flex h-full">
        {/* sidebar — context, with a collapse control that focuses on layout */}
        <div className="flex w-1/5 flex-col gap-1.5 border-r border-border bg-muted/40 p-2">
          <div className="flex items-center justify-between gap-1">
            <div
              className={cn("h-2 w-6 rounded bg-muted-foreground/30", DIMMER)}
            />
            <span className={ctl(isLayout)}>
              <PanelLeftIcon className="size-2.5" />
            </span>
          </div>
          {isLayout && (
            <div className="flex justify-end">
              <Tag>collapse</Tag>
            </div>
          )}
          <div className={cn("space-y-1.5", DIMMER)}>
            <Row />
            <Row />
            <Row />
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          {/* control toolbar: hide tutorial · swap split */}
          <div className="flex items-center justify-end gap-1.5 border-b border-border px-2 py-1">
            {isLayout && <Tag>hide</Tag>}
            <span className={ctl(isLayout)}>
              <PanelLeftCloseIcon className="size-2.5" />
            </span>
            {isLayout && <Tag>split</Tag>}
            <span className={ctl(isLayout)}>
              <Columns2Icon className="size-2.5" />
            </span>
          </div>

          {/* tutorial | resizable handle | terminal */}
          <div className="relative flex min-h-0 flex-1">
            <div className="flex flex-[1.6] flex-col p-2">
              <div
                className={cn(
                  "text-[9px] font-semibold text-muted-foreground",
                  DIMMER,
                )}
              >
                Tutorial Markdown
              </div>
              <div className={cn("mt-1 space-y-1", DIMMER)}>
                <div className="h-1.5 w-full rounded bg-muted-foreground/20" />
                <div className="h-1.5 w-3/4 rounded bg-muted-foreground/20" />
              </div>
              {/* page navigation */}
              <div className="mt-auto flex items-center justify-between border-t border-border pt-1.5">
                <span
                  className={cn(
                    "rounded border border-border px-1.5 py-0.5 text-muted-foreground",
                    DIMMER,
                  )}
                >
                  ‹ Prev
                </span>
                <div className={cn("flex items-center gap-1", DIMMER)}>
                  <span className="size-1.5 rounded-full bg-muted-foreground/30" />
                  <span className="size-1.5 rounded-full bg-primary" />
                  <span className="size-1.5 rounded-full bg-muted-foreground/30" />
                </div>
                <div className="flex items-center gap-1">
                  {isNav && <Tag>next →</Tag>}
                  <span
                    className={cn(
                      "rounded bg-primary px-1.5 py-0.5 font-medium text-primary-foreground",
                      isNav ? GLOW : DIMMER,
                    )}
                  >
                    Next ›
                  </span>
                </div>
              </div>
            </div>

            {/* resizable partition */}
            <div
              className={cn(
                "flex items-center justify-center bg-primary/20 px-px",
                !isLayout && DIMMER,
              )}
            >
              <span
                className={cn(
                  "flex items-center bg-primary/15 py-1 text-primary",
                  isLayout && GLOW,
                )}
              >
                <GripVerticalIcon className="size-2.5" />
              </span>
            </div>
            {isLayout && (
              <span className="absolute left-[62%] top-1 -translate-x-1/2 rounded border border-primary/40 bg-background px-1 font-medium text-primary">
                drag to resize ↔
              </span>
            )}

            {/* terminal pane */}
            <div className="flex flex-1 flex-col">
              <div className="flex items-center gap-1 border-b border-border px-1.5 py-1">
                <span
                  className={cn(
                    "rounded bg-muted px-1.5 py-0.5 text-muted-foreground",
                    isTerminal ? DIM : DIMMER,
                  )}
                >
                  bash
                </span>
                <span
                  className={cn(
                    "rounded bg-muted/50 px-1.5 py-0.5 text-muted-foreground",
                    isTerminal ? DIM : DIMMER,
                  )}
                >
                  node
                </span>
                {isTerminal && <Tag>add →</Tag>}
                <span className={ctl(isTerminal)}>
                  <PlusIcon className="size-2.5" />
                </span>
              </div>
              <div
                className={cn(
                  "flex-1 space-y-1 bg-zinc-900 p-1.5",
                  isTerminal ? DIM : DIMMER,
                )}
              >
                <div className="h-1.5 w-2/3 rounded bg-emerald-500/70" />
                <div className="h-1.5 w-1/2 rounded bg-zinc-600" />
                <div className="h-1.5 w-3/5 rounded bg-zinc-600" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </Frame>
  );
}

// --- Steps ----------------------------------------------------------------

interface TourStep {
  title: string;
  body: string;
  // A hero step shows a big centered icon; a walkthrough step shows a mockup.
  icon?: LucideIcon;
  illustration?: React.ReactNode;
}

const STEPS: TourStep[] = [
  {
    icon: RocketIcon,
    title: "Welcome to demoer",
    body: "Lets show you some of the features.",
  },
  {
    title: "Launch a tutorial",
    body: "Choose one from the list on the Tutorials page to launch it.",
    illustration: <LaunchMock />,
  },
  {
    title: "Turn the page",
    body: "Step through the tutorial documentation at your own pace.",
    illustration: <WorkspaceDiagram focus="nav" />,
  },
  {
    title: "Work in the terminal",
    body: "Copy and Paste with your native clipboard, ctrl + c to kill commands, and open extra terminals with the + button.",
    illustration: <WorkspaceDiagram focus="terminal" />,
  },
  {
    title: "Make it yours",
    body: "Collapse the sidebar, hide the tutorial, swap the layouts, or drag to resize.",
    illustration: <WorkspaceDiagram focus="layout" />,
  },
  {
    icon: PartyPopperIcon,
    title: "You're all set",
    body: "Reopen this guide anytime from the account menu.",
  },
];

interface WelcomeTourProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function WelcomeTour({ open, onOpenChange }: WelcomeTourProps) {
  const [step, setStep] = useState(0);

  // Restart at the first step each time the guide is (re)opened.
  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  const current = STEPS[step];
  const Icon = current.icon;
  const isFirst = step === 0;
  const isLast = step === STEPS.length - 1;

  const finish = () => onOpenChange(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {current.illustration ? (
          <div className="flex flex-col gap-4 p-4">
            {current.illustration}
            <DialogHeader className="gap-1.5">
              <DialogTitle className="text-center text-lg">
                {current.title}
              </DialogTitle>
              <DialogDescription className="text-center text-sm">
                {current.body}
              </DialogDescription>
            </DialogHeader>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 pt-2 text-center">
            {Icon && (
              <span className="flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <Icon className="size-7" />
              </span>
            )}
            <DialogHeader className="gap-2">
              <DialogTitle className="text-center text-xl">
                {current.title}
              </DialogTitle>
              <DialogDescription className="text-center text-sm leading-relaxed">
                {current.body}
              </DialogDescription>
            </DialogHeader>
          </div>
        )}

        <div className="flex justify-center gap-1.5 py-1">
          {STEPS.map((_, i) => (
            <button
              key={i}
              type="button"
              aria-label={`Go to step ${i + 1}`}
              onClick={() => setStep(i)}
              className={cn(
                "h-1.5 rounded-full transition-all",
                i === step ? "w-5 bg-primary" : "w-1.5 bg-muted-foreground/30",
              )}
            />
          ))}
        </div>

        <DialogFooter className="sm:justify-between">
          {isFirst ? (
            <Button variant="ghost" size="sm" onClick={finish}>
              Skip
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setStep((s) => Math.max(0, s - 1))}
            >
              Back
            </Button>
          )}
          {isLast ? (
            <Button size="sm" onClick={finish}>
              Get started
            </Button>
          ) : (
            <Button size="sm" onClick={() => setStep((s) => s + 1)}>
              Next
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
