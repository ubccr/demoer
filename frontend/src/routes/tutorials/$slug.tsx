import { useEffect, useRef, useState } from "react";
import {
  createFileRoute,
  Link,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { z } from "zod";
import { toast } from "sonner";
import { MarkdownView } from "@/components/MarkdownView";
import { Terminal } from "@/components/Terminal";
import type { TerminalConnState } from "@/components/Terminal";
import { SessionHealth } from "@/components/SessionHealth";
import { useLaunch } from "@/components/tutorial/useLaunch";
import { usePanelOrientation } from "@/components/tutorial/usePanelOrientation";
import { useTerminalTabs } from "@/components/tutorial/useTerminalTabs";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from "@/components/ui/resizable";
import { useDefaultLayout, usePanelRef } from "react-resizable-panels";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { apiFetch, apiPost } from "@/lib/api";
import { fetchSession } from "@/lib/auth";
import type { TutorialWithPages } from "@/types";
import { useActiveSession } from "@/lib/session-context";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  RotateCcwIcon,
  Trash2Icon,
  Loader2Icon,
  PanelLeftCloseIcon,
  BookOpenIcon,
  Columns2Icon,
  Rows2Icon,
  PlusIcon,
  XIcon,
} from "lucide-react";

const searchSchema = z.object({
  page: z.number().int().min(1).catch(1),
  service: z.string().optional().catch(undefined),
});

type SearchParams = z.infer<typeof searchSchema>;

export const Route = createFileRoute("/tutorials/$slug")({
  validateSearch: searchSchema,
  beforeLoad: async () => {
    const session = await fetchSession();
    if (!session?.user) throw redirect({ to: "/login" });
  },
  loader: ({ params: { slug } }) =>
    apiFetch<TutorialWithPages>(`/tutorials/${encodeURIComponent(slug)}`),
  component: TutorialPage,
  errorComponent: () => (
    <div className="flex h-screen flex-col items-center justify-center gap-4">
      <p className="text-destructive">Tutorial not found</p>
      <Link to="/" className="text-sm text-muted-foreground underline">
        Back to tutorials
      </Link>
    </div>
  ),
});

function connectionLabel(
  state: TerminalConnState | undefined,
  resuming: boolean,
): { label: string; tone: string } {
  switch (state) {
    case "open":
      return { label: "Connected", tone: "text-green-500" };
    case "reconnecting":
      return { label: "Reconnecting…", tone: "text-amber-500" };
    case "dead":
      return { label: "Container stopped", tone: "text-destructive" };
    case "closed":
      return { label: "Disconnected", tone: "text-destructive" };
    default:
      // Connecting, or ready but not yet reported.
      return { label: resuming ? "Resuming session…" : "Connecting…", tone: "text-amber-500" };
  }
}

function TutorialPage() {
  const tutorial = Route.useLoaderData();
  const { page, service: activeService } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { setActiveSession } = useActiveSession();

  const { launch, pullLog, generation, relaunch, fail } = useLaunch(tutorial.slug);
  const session = launch.status === "ready" ? launch.session : null;
  const sessionId = session?.sessionId;
  const services = session?.services ?? [];
  const { tabs, baseTabs, selectedTab, selectTab: setSelectedTab, focusTabId, addTab, closeTab, reportStatus, connState } =
    useTerminalTabs(session, generation, activeService);
  const [resetting, setResetting] = useState(false);

  const tutorialPanelRef = usePanelRef();
  const pageScrollRef = useRef<HTMLDivElement>(null);
  const layout = useDefaultLayout({
    id: "demoer.tutorialLayout",
    storage: localStorage,
  });
  const { orientation, toggle: toggleOrientation } = usePanelOrientation();
  const [tutorialHidden, setTutorialHidden] = useState(false);

  const toggleTutorial = () => {
    const panel = tutorialPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.expand();
    else panel.collapse();
  };

  const currentPage = Math.min(page - 1, tutorial.pages.length - 1);
  const totalPages = tutorial.pages.length;

  // Each page swaps content into the same scroll container, which keeps its scrollTop from the previous page. Snap back to the top on page change.
  useEffect(() => {
    pageScrollRef.current?.scrollTo({ top: 0 });
  }, [currentPage]);

  const setPage = (pageIndex: number) => {
    navigate({
      search: (prev: SearchParams) => ({ ...prev, page: pageIndex + 1 }),
      replace: true,
    });
  };

  const selectTab = (id: string) => {
    setSelectedTab(id);
    // Reflect base-service tabs in the URL so deep links and the sidebar stay in sync.
    if (baseTabs.some((t) => t.id === id)) {
      navigate({
        search: (prev: SearchParams) => ({ ...prev, service: id }),
        replace: true,
      });
    }
  };

  // No cleanup on purpose: the active session stays in the sidebar after leaving the page, so the user can navigate back to it. It is replaced when another tutorial launches and cleared on sign-out.
  useEffect(() => {
    if (!session) return;
    setActiveSession({
      slug: tutorial.slug,
      sessionId: session.sessionId,
      exposedPorts: session.exposedPorts,
      proxyConfig: session.proxyConfig,
    });
  }, [session, tutorial.slug]);

  // Tells the class roster which page the learner is on.
  useEffect(() => {
    if (!sessionId) return;
    apiPost(`/sessions/${sessionId}/page`, { page: currentPage + 1 }).catch(() => {
      /* best-effort — page tracking is non-critical */
    });
  }, [sessionId, currentPage]);

  const { label: connLabel, tone: connTone } = connectionLabel(
    connState,
    !!session && session.status !== "running",
  );

  const resetSession = () => {
    if (!sessionId) return;
    setResetting(true);
    apiPost(`/sessions/${sessionId}/reset`)
      .then(relaunch)
      .catch(() => fail("Failed to reset session"))
      .finally(() => setResetting(false));
  };

  const stopSession = () => {
    if (!sessionId) return;
    // Leave the page at once; teardown runs in the background and the sidebar catches up.
    setActiveSession(null);
    navigate({ to: "/tutorials" });
    apiPost(`/sessions/${sessionId}/delete`).catch(() => {
      toast.error("Failed to stop the tutorial. It may still be running.");
    });
  };

  const pageContent = tutorial.pages[currentPage]?.content ?? "";

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <ResizablePanelGroup
        orientation={orientation}
        defaultLayout={layout.defaultLayout}
        onLayoutChanged={layout.onLayoutChanged}
        className="flex-1 min-h-0 overflow-hidden"
      >
        <ResizablePanel
          id="tutorial"
          defaultSize={40}
          minSize={20}
          collapsible
          collapsedSize={0}
          panelRef={tutorialPanelRef}
          onResize={(size) => setTutorialHidden(size.asPercentage === 0)}
        >
          <div className="flex h-full flex-col overflow-hidden">
            <div ref={pageScrollRef} className="flex-1 min-h-0 overflow-y-auto p-6">
              <MarkdownView slug={tutorial.slug}>{pageContent}</MarkdownView>
            </div>

            {totalPages > 1 && (
              <div className="shrink-0 flex items-center justify-between border-t border-border px-6 py-3">
                <button
                  onClick={() => setPage(Math.max(0, currentPage - 1))}
                  disabled={currentPage === 0}
                  className="flex items-center gap-1 rounded-md px-3 py-1.5 text-sm font-medium hover:bg-secondary disabled:opacity-30 disabled:hover:bg-transparent"
                >
                  <ChevronLeftIcon className="size-4" />
                  Prev
                </button>
                <span className="text-sm text-muted-foreground">
                  Page {currentPage + 1} of {totalPages}
                </span>
                <button
                  onClick={() =>
                    setPage(Math.min(totalPages - 1, currentPage + 1))
                  }
                  disabled={currentPage === totalPages - 1}
                  className="flex items-center gap-1 rounded-md px-3 py-1.5 text-sm font-medium hover:bg-secondary disabled:opacity-30 disabled:hover:bg-transparent"
                >
                  Next
                  <ChevronRightIcon className="size-4" />
                </button>
              </div>
            )}
          </div>
        </ResizablePanel>

        <ResizableHandle withHandle />

        <ResizablePanel id="terminal" defaultSize={60} minSize={30}>
          <div className="flex h-full flex-col p-2">
            <div className="flex shrink-0 items-center justify-between gap-2 px-1 pb-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className={`text-xs ${connTone}`}>
                  {launch.status === "ready" ? connLabel : ""}
                </span>
                {/* A service with demoer.exec "false" has no terminal, and a crashed container leaves the connection label describing another service, so health is shown separately. */}
                {launch.status === "ready" && (
                  <>
                    <span className="text-xs text-muted-foreground">·</span>
                    <SessionHealth sessionId={launch.session.sessionId} />
                  </>
                )}
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={toggleTutorial}
                  aria-label={
                    tutorialHidden ? "Show tutorial" : "Hide tutorial"
                  }
                  title={tutorialHidden ? "Show tutorial" : "Hide tutorial"}
                >
                  {tutorialHidden ? (
                    <BookOpenIcon className="size-3.5" />
                  ) : (
                    <PanelLeftCloseIcon className="size-3.5" />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={toggleOrientation}
                  aria-label={
                    orientation === "horizontal"
                      ? "Stack vertically"
                      : "Side by side"
                  }
                  title={
                    orientation === "horizontal"
                      ? "Stack vertically"
                      : "Side by side"
                  }
                >
                  {orientation === "horizontal" ? (
                    <Rows2Icon className="size-3.5" />
                  ) : (
                    <Columns2Icon className="size-3.5" />
                  )}
                </Button>
                {launch.status === "ready" &&
                  services.length > 0 &&
                  (services.length === 1 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => addTab(services[0]!)}
                      aria-label="New terminal"
                      title="New terminal"
                    >
                      <PlusIcon className="size-3.5" />
                      Terminal
                    </Button>
                  ) : (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label="New terminal"
                            title="New terminal"
                          >
                            <PlusIcon className="size-3.5" />
                            Terminal
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end">
                        <DropdownMenuGroup>
                          <DropdownMenuLabel>
                            New terminal in…
                          </DropdownMenuLabel>
                          {services.map((s) => (
                            <DropdownMenuItem
                              key={s}
                              onClick={() => addTab(s)}
                            >
                              {s}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ))}
                {launch.status === "ready" && (
                  <>
                    <ConfirmDialog
                      title="Reset this tutorial?"
                      description="This restarts the session's containers from a clean state. Any changes you've made inside the terminal will be lost."
                      confirmLabel="Reset"
                      onConfirm={resetSession}
                      trigger={
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={resetting}
                        >
                          <RotateCcwIcon
                            className={
                              resetting
                                ? "size-3.5 animate-spin"
                                : "size-3.5"
                            }
                          />
                          Reset
                        </Button>
                      }
                    />
                    <ConfirmDialog
                      title="Stop this tutorial?"
                      description="This tears down the session and its containers. You'll need to launch the tutorial again to continue."
                      confirmLabel="Stop"
                      destructive
                      onConfirm={stopSession}
                      trigger={
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={resetting}
                          className="text-destructive hover:text-destructive"
                        >
                          <Trash2Icon className="size-3.5" />
                          Stop
                        </Button>
                      }
                    />
                  </>
                )}
              </div>
            </div>
            {
              <>
                {launch.status === "launching" && (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4">
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2Icon className="size-4 animate-spin" />
                      {launch.message ?? "Starting session…"}
                    </div>
                    {pullLog.size > 0 && (
                      <pre className="max-h-72 w-full max-w-2xl overflow-auto rounded-md border bg-muted/40 p-3 text-left font-mono text-[11px] leading-relaxed text-muted-foreground">
                        {[...pullLog.values()].join("\n")}
                      </pre>
                    )}
                  </div>
                )}
                {launch.status === "error" && (
                  <div className="flex flex-1 items-center justify-center">
                    <p className="text-sm text-destructive">{launch.message}</p>
                  </div>
                )}
                {launch.status === "ready" && tabs.length > 0 && (
                  // Always through Tabs, even for one terminal, so adding a second shell never remounts the first.
                  <Tabs
                    value={selectedTab}
                    onValueChange={(value) => selectTab(value as string)}
                    className="flex flex-1 min-h-0 flex-col gap-0 overflow-hidden"
                  >
                    <TabsList className="shrink-0 w-full justify-start overflow-x-auto rounded-b-none border-b border-border">
                      {tabs.map((tab) => (
                        <TabsTrigger
                          key={tab.id}
                          value={tab.id}
                          className="shrink-0 flex justify-between"
                        >
                          <span aria-hidden="true"></span>
                          <span>{tab.label}</span>
                          {tab.closable ? (
                            <span
                              role="button"
                              tabIndex={0}
                              aria-label={`Close ${tab.label}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                closeTab(tab.id);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.stopPropagation();
                                  closeTab(tab.id);
                                }
                              }}
                              className="float-end rounded p-0.5 opacity-60 transition-opacity hover:bg-secondary hover:opacity-100"
                            >
                              <XIcon className="size-3" />
                            </span>
                          ) : (
                            <span aria-hidden="true"></span>
                          )}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                    {tabs.map((tab) => (
                      <TabsContent
                        key={tab.id}
                        value={tab.id}
                        keepMounted
                        className="flex-1 min-h-0 overflow-hidden p-1"
                      >
                        <Terminal
                          sessionId={launch.session.sessionId}
                          service={tab.service}
                          termId={tab.id}
                          autoFocus={tab.id === focusTabId}
                          onStatus={reportStatus(tab.id)}
                        />
                      </TabsContent>
                    ))}
                  </Tabs>
                )}
              </>
            }
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}
