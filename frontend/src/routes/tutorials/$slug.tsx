import { useCallback, useEffect, useRef, useState } from "react";
import {
  createFileRoute,
  Link,
  notFound,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { z } from "zod";
import { toast } from "sonner";
import { MarkdownView } from "@/components/MarkdownView";
import { Terminal } from "@/components/Terminal";
import type { TerminalConnState } from "@/components/Terminal";
import { SessionHealth } from "@/components/SessionHealth";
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
import { apiFetch } from "@/lib/api";
import { fetchSession } from "@/lib/auth";
import type {
  TutorialWithPages,
  SessionResponse,
  SessionCheckResponse,
  ExposedPort,
  ProxyConfig,
  SessionStatusValue,
} from "@/types";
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
  session: z.string().optional().catch(undefined),
});

type SearchParams = z.infer<typeof searchSchema>;

export const Route = createFileRoute("/tutorials/$slug")({
  validateSearch: searchSchema,
  beforeLoad: async () => {
    const session = await fetchSession();
    if (!session?.user) throw redirect({ to: "/login" });
  },
  loader: async ({ params: { slug } }) => {
    const tutorial = await apiFetch<TutorialWithPages | null>(
      `/tutorials/${encodeURIComponent(slug)}`,
    );
    if (!tutorial) throw notFound();
    return tutorial;
  },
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

type LaunchState =
  | { status: "idle" }
  | { status: "launching"; message?: string }
  | {
      status: "ready";
      sessionId: string;
      services?: string[];
      primary?: string;
      exposedPorts?: ExposedPort[];
      proxyConfig?: ProxyConfig;
      sessionStatus?: SessionStatusValue;
    }
  | { status: "error"; message: string };

// Base tabs (one per compose service) cannot be closed; extra tabs are user-added shells. The tab id keys the <Terminal> and its connection state, so two shells into one service stay distinct.
type TermTab = {
  id: string;
  service: string | undefined;
  label: string;
  closable: boolean;
};

// "auto" follows the viewport; an explicit choice overrides it.
const ORIENTATION_KEY = "demoer.tutorialLayout.orientation";
type OrientationPref = "auto" | "horizontal" | "vertical";

function readOrientationPref(): OrientationPref {
  try {
    const v = localStorage.getItem(ORIENTATION_KEY);
    if (v === "auto" || v === "horizontal" || v === "vertical") return v;
  } catch {
    /* localStorage unavailable */
  }
  return "auto";
}

// One row per layer, keyed by its leading id, so progress updates rewrite in place like the docker CLI.
function pullKey(line: string): string {
  const parts = line.split(/\s+/);
  const first = parts[0] ?? line;
  if (/^(Container|Network|Volume|Image)$/i.test(first) && parts[1])
    return `${first} ${parts[1]}`;
  return first;
}

function TutorialPage() {
  const tutorial = Route.useLoaderData();
  const {
    page,
    service: activeService,
    session: sessionParam,
  } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const [launch, setLaunch] = useState<LaunchState>({ status: "idle" });
  const [pullLog, setPullLog] = useState<Map<string, string>>(() => new Map());
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState<null | "reset">(null);
  // Reset whenever the session relaunches.
  const [extraTerms, setExtraTerms] = useState<TermTab[]>([]);
  const [activeTab, setActiveTab] = useState<string | undefined>(undefined);
  // Set when the user adds a terminal; only that Terminal reads it, at mount.
  const [focusTermId, setFocusTermId] = useState<string | undefined>(undefined);
  const { setActiveSession } = useActiveSession();

  const tutorialPanelRef = usePanelRef();
  const pageScrollRef = useRef<HTMLDivElement>(null);
  const layout = useDefaultLayout({
    id: "demoer.tutorialLayout",
    storage: localStorage,
  });
  const [orientationPref, setOrientationPref] =
    useState<OrientationPref>(readOrientationPref);
  const [autoOrientation, setAutoOrientation] = useState<
    "horizontal" | "vertical"
  >(() =>
    window.matchMedia("(max-width: 767px)").matches ? "vertical" : "horizontal",
  );
  const [tutorialHidden, setTutorialHidden] = useState(false);
  const effectiveOrientation =
    orientationPref === "auto" ? autoOrientation : orientationPref;

  useEffect(() => {
    const mql = window.matchMedia("(max-width: 767px)");
    const onChange = () =>
      setAutoOrientation(mql.matches ? "vertical" : "horizontal");
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(ORIENTATION_KEY, orientationPref);
    } catch {
      /* localStorage unavailable */
    }
  }, [orientationPref]);

  // Toggle commits an explicit orientation (leaving "auto" after the first manual use).
  const toggleOrientation = () =>
    setOrientationPref(
      effectiveOrientation === "horizontal" ? "vertical" : "horizontal",
    );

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

  const setActiveService = (service: string) => {
    navigate({
      search: (prev: SearchParams) => ({ ...prev, service }),
      replace: true,
    });
  };

  useEffect(() => {
    if (!tutorial?.slug) return;
    let cancelled = false;
    let es: EventSource | null = null;
    const closeEs = () => {
      es?.close();
      es = null;
    };
    setLaunch({ status: "launching" });
    setPullLog(new Map());
    // A relaunch (reset / new slug) invalidates any user-added terminals.
    setExtraTerms([]);

    const applyReady = (result: {
      sessionId: string;
      services?: string[];
      primary?: string;
      exposedPorts?: ExposedPort[];
      proxyConfig?: ProxyConfig;
      status?: SessionStatusValue;
    }) => {
      setLaunch({
        status: "ready",
        sessionId: result.sessionId,
        services: result.services,
        primary: result.primary,
        exposedPorts: result.exposedPorts,
        proxyConfig: result.proxyConfig,
        sessionStatus: result.status,
      });
      // `service` is deliberately not seeded: empty makes the selection default to the first tab, and an explicit `?service=` is still honored.
      navigate({
        search: (prev: SearchParams) => ({
          ...prev,
          session: result.sessionId,
        }),
        replace: true,
      });
    };

    // Buffered history replays on connect, so a returning client sees the messages so far.
    const subscribe = (
      id: string,
      onTerminal: (phase: "ready" | "error", message: string) => void,
    ) => {
      closeEs();
      es = new EventSource(`/api/sessions/launch/${id}/events`, {
        withCredentials: true,
      });
      es.addEventListener("progress", (e) => {
        if (cancelled) return;
        try {
          const ev = JSON.parse((e as MessageEvent).data) as {
            phase: string;
            message: string;
          };
          if (ev.phase === "ready" || ev.phase === "error") {
            onTerminal(ev.phase, ev.message);
          } else {
            setLaunch({ status: "launching", message: ev.message });
          }
        } catch {
          /* ignore malformed progress frames */
        }
      });
      es.addEventListener("output", (e) => {
        if (cancelled) return;
        try {
          const ev = JSON.parse((e as MessageEvent).data) as { line: string };
          if (!ev.line) return;
          setPullLog((prev) => {
            const next = new Map(prev);
            next.set(pullKey(ev.line), ev.line);
            return next;
          });
        } catch {
          /* ignore malformed output frames */
        }
      });
    };

    // A launch we navigated away from: follow its sessionId stream until it reports ready or errors.
    const followCreating = (sessionId: string) =>
      new Promise<void>((resolve) => {
        subscribe(sessionId, async (phase, message) => {
          if (cancelled) return resolve();
          if (phase === "error") {
            setLaunch({ status: "error", message });
            return resolve();
          }
          const fresh = await apiFetch<SessionCheckResponse | null>(
            `/sessions/${encodeURIComponent(sessionId)}`,
          ).catch(() => null);
          if (!cancelled) {
            if (fresh) applyReady({ sessionId, ...fresh });
            else
              setLaunch({
                status: "error",
                message: "Failed to start session",
              });
          }
          resolve();
        });
      });

    const run = async () => {
      try {
        // Resume an existing session named in the URL, if it's still alive.
        if (sessionParam) {
          const existing = await apiFetch<SessionCheckResponse | null>(
            `/sessions/${encodeURIComponent(sessionParam)}`,
          ).catch(() => null);
          if (cancelled) return;
          if (existing) {
            if (existing.status === "creating")
              await followCreating(sessionParam);
            else applyReady({ sessionId: sessionParam, ...existing });
            return;
          }
        }

        // Open the progress stream first, then POST with its id.
        const launchId = crypto.randomUUID();
        subscribe(launchId, () => {
          /* fresh-launch completion is driven by the POST result below */
        });

        const result = await apiFetch<SessionResponse>("/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug: tutorial.slug, launchId }),
        });
        if (cancelled) return;
        if (!result?.sessionId) throw new Error("Launch failed");
        // Dedupe hit an in-flight launch — follow that session's stream instead.
        if (result.status === "creating")
          await followCreating(result.sessionId);
        else applyReady(result);
      } catch {
        if (!cancelled)
          setLaunch({ status: "error", message: "Failed to start session" });
      } finally {
        closeEs();
      }
    };

    run();

    return () => {
      cancelled = true;
      closeEs();
    };
  }, [tutorial.slug, reloadKey]);

  useEffect(() => {
    if (launch.status === "ready") {
      setActiveSession({
        slug: tutorial.slug,
        sessionId: launch.sessionId,
        exposedPorts: launch.exposedPorts ?? [],
        proxyConfig: launch.proxyConfig,
      });
    }
    // Intentionally no cleanup: the active session persists in the sidebar after leaving the tutorial page so the user can navigate back to it. It's replaced when another tutorial launches and cleared on sign-out.
  }, [launch.status, tutorial.slug]);

  // Fires when the session goes live and on each page navigation.
  const readySessionId =
    launch.status === "ready" ? launch.sessionId : undefined;
  useEffect(() => {
    if (!readySessionId) return;
    apiFetch(`/sessions/${readySessionId}/page`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: currentPage + 1 }),
    }).catch(() => {
      /* best-effort — page tracking is non-critical */
    });
  }, [readySessionId, currentPage]);

  // Ids of the base tabs, read by syncTerminals below (which is defined before baseTabs exists). Refreshed each render, so reads are always current.
  const baseTabIdsRef = useRef<string[]>([]);
  // A tab is pruned only once the server has reported it: a new tab exists before its exec does, and a sync racing the WebSocket must not remove it.
  const confirmedTermIds = useRef<Set<string>>(new Set());

  // Execs outlive the WebSocket, so the server's list is the truth: adopt shells this client does not know and drop tabs whose shell is gone.
  const syncTerminals = useCallback(() => {
    if (!readySessionId) return;
    apiFetch<{ terminals: { termId: string; service: string }[] }>(
      `/sessions/${readySessionId}/terminals`,
    )
      .then((res) => {
        const live = new Set(res.terminals.map((t) => t.termId));
        for (const id of live) confirmedTermIds.current.add(id);
        const baseIds = new Set(baseTabIdsRef.current);
        const stale = (id: string) =>
          !live.has(id) && !baseIds.has(id) && confirmedTermIds.current.has(id);

        setExtraTerms((prev) => {
          const kept = prev.filter((t) => !stale(t.id));
          const known = new Set([...baseIds, ...kept.map((t) => t.id)]);
          // Numbered per service; the base tab is implicitly (1). Counting across the whole list would label one extra `app` and one extra `db` as "app (2)" and "db (3)".
          const nthByService = new Map<string | undefined, number>();
          for (const t of kept) {
            nthByService.set(t.service, (nthByService.get(t.service) ?? 1) + 1);
          }
          const restored = res.terminals
            .filter((t) => !known.has(t.termId) && t.termId !== "primary")
            .map((t) => {
              const nth = (nthByService.get(t.service) ?? 1) + 1;
              nthByService.set(t.service, nth);
              return {
                id: t.termId,
                service: t.service,
                label: `${t.service} (${nth})`,
                closable: true,
              };
            });
          if (restored.length === 0 && kept.length === prev.length) return prev;
          return [...kept, ...restored];
        });

        // Drop status for pruned tabs so a departed terminal's last state doesn't keep dragging the connection banner down.
        setConnByService((prev) => {
          const next = Object.fromEntries(
            Object.entries(prev).filter(([id]) => !stale(id)),
          );
          return Object.keys(next).length === Object.keys(prev).length
            ? prev
            : next;
        });
      })
      .catch(() => {
        /* best-effort — a missing list just means nothing to reconcile */
      });
  }, [readySessionId]);

  // Without the stream, a shell opened or closed in another browser tab would not show here until a reload.
  useEffect(() => {
    if (!readySessionId) return;
    syncTerminals();
    const es = new EventSource("/api/sessions/events", {
      withCredentials: true,
    });
    es.addEventListener("terminals", (e) => {
      if ((e as MessageEvent).data === readySessionId) syncTerminals();
    });
    return () => es.close();
  }, [readySessionId, syncTerminals]);

  // Keyed by tab id so several shells into one service track independently.
  const [connByService, setConnByService] = useState<
    Record<string, TerminalConnState>
  >({});

  // With no named service, a single primary terminal is still shown.
  const baseTabs: TermTab[] =
    launch.status === "ready"
      ? launch.services && launch.services.length > 0
        ? launch.services.map((s) => ({
            id: s,
            service: s,
            label: s,
            closable: false,
          }))
        : [
            {
              id: "primary",
              service: activeService ?? launch.primary,
              label: "Terminal",
              closable: false,
            },
          ]
      : [];
  baseTabIdsRef.current = baseTabs.map((t) => t.id);
  const allTabs: TermTab[] = [...baseTabs, ...extraTerms];

  const addableServices: string[] =
    launch.status === "ready"
      ? launch.services && launch.services.length > 0
        ? launch.services
        : launch.primary
          ? [launch.primary]
          : []
      : [];

  // Derived every render so <Tabs> always has a defined value: undefined makes Base UI treat it as uncontrolled and select nothing.
  const selectedTab =
    activeTab && allTabs.some((t) => t.id === activeTab)
      ? activeTab
      : activeService && baseTabs.some((t) => t.id === activeService)
        ? activeService
        : baseTabs[0]?.id;

  const selectTab = (id: string) => {
    setActiveTab(id);
    // Reflect base-service tabs in the URL so deep links + the sidebar stay in sync.
    const base = baseTabs.find((t) => t.id === id);
    if (base?.service) setActiveService(base.service);
  };

  const addTerminal = (service: string) => {
    const id = crypto.randomUUID();
    const nth = extraTerms.filter((t) => t.service === service).length + 2;
    setExtraTerms((prev) => [
      ...prev,
      { id, service, label: `${service} (${nth})`, closable: true },
    ]);
    setActiveTab(id);
    setFocusTermId(id);
  };

  // UI only; callers decide whether the server-side shell is also torn down.
  const forgetTerminal = (id: string) => {
    setExtraTerms((prev) => prev.filter((t) => t.id !== id));
    setConnByService((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setActiveTab((cur) => (cur === id ? baseTabs[0]?.id : cur));
  };

  const closeTerminal = (id: string) => {
    forgetTerminal(id);
    // Closing a tab is deliberate, so tear the shell down server-side. Merely unmounting (navigating away) leaves it running to reattach to later.
    if (readySessionId) {
      apiFetch(
        `/sessions/${readySessionId}/terminals/${encodeURIComponent(id)}/close`,
        { method: "POST" },
      ).catch(() => {
        /* best-effort — it'll be reaped when the session stops */
      });
    }
  };

  const handleStatus = (key: string) => (state: TerminalConnState) => {
    setConnByService((prev) => ({ ...prev, [key]: state }));
    // An ended extra tab is removed; base tabs stay so the connection banner can still report the state.
    if (state === "ended" && extraTerms.some((t) => t.id === key)) {
      forgetTerminal(key);
    }
  };

  const conns = Object.values(connByService);
  // Reconnecting outranks open: with several terminals up, a dropped one is the thing worth surfacing. "closed" stays last so one exited shell doesn't report the whole session as down.
  const connState: TerminalConnState | undefined = conns.includes("reconnecting")
    ? "reconnecting"
    : conns.includes("open")
      ? "open"
      : conns.includes("connecting")
        ? "connecting"
        : // Ranked under the live states on purpose: with one shell working and another on a crashed service, this label describes the working one.
          conns.includes("dead")
          ? "dead"
          : conns.length > 0
            ? "closed"
            : undefined;
  const startedSuspended =
    launch.status === "ready" &&
    !!launch.sessionStatus &&
    launch.sessionStatus !== "running";

  let connLabel = "Session active";
  let connTone = "text-muted-foreground";
  if (connState === "open") {
    connLabel = "Connected";
    connTone = "text-green-500";
  } else if (connState === "reconnecting") {
    connLabel = "Reconnecting…";
    connTone = "text-amber-500";
  } else if (connState === "dead") {
    connLabel = "Container stopped";
    connTone = "text-destructive";
  } else if (connState === "closed") {
    connLabel = "Disconnected";
    connTone = "text-destructive";
  } else {
    // connecting, or ready-but-not-yet-reported
    connLabel = startedSuspended ? "Resuming session…" : "Connecting…";
    connTone = "text-amber-500";
  }

  const resetSession = () => {
    if (launch.status !== "ready") return;
    const id = launch.sessionId;
    setBusy("reset");
    setLaunch({ status: "launching" });
    apiFetch(`/sessions/${id}/reset`, { method: "POST" })
      .then(() => setReloadKey((k) => k + 1))
      .catch(() =>
        setLaunch({ status: "error", message: "Failed to reset session" }),
      )
      .finally(() => setBusy(null));
  };

  const stopSession = () => {
    if (launch.status !== "ready") return;
    const id = launch.sessionId;
    // Leave the page at once; teardown runs in the background and the sidebar catches up.
    setActiveSession(null);
    navigate({ to: "/tutorials" });
    apiFetch(`/sessions/${id}/delete`, { method: "POST" }).catch(() => {
      toast.error("Failed to stop the tutorial. It may still be running.");
    });
  };

  const pageContent = tutorial.pages[currentPage]?.content ?? "";

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <ResizablePanelGroup
        orientation={effectiveOrientation}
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
                    <SessionHealth sessionId={launch.sessionId} />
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
                    effectiveOrientation === "horizontal"
                      ? "Stack vertically"
                      : "Side by side"
                  }
                  title={
                    effectiveOrientation === "horizontal"
                      ? "Stack vertically"
                      : "Side by side"
                  }
                >
                  {effectiveOrientation === "horizontal" ? (
                    <Rows2Icon className="size-3.5" />
                  ) : (
                    <Columns2Icon className="size-3.5" />
                  )}
                </Button>
                {launch.status === "ready" &&
                  addableServices.length > 0 &&
                  (addableServices.length === 1 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => addTerminal(addableServices[0])}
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
                          {addableServices.map((s) => (
                            <DropdownMenuItem
                              key={s}
                              onClick={() => addTerminal(s)}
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
                          disabled={busy !== null}
                        >
                          <RotateCcwIcon
                            className={
                              busy === "reset"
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
                          disabled={busy !== null}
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
                {launch.status === "ready" && allTabs.length > 0 && (
                  // Always through Tabs, even for one terminal, so adding a second shell never remounts the first.
                  <Tabs
                    value={selectedTab}
                    onValueChange={(value) => selectTab(value as string)}
                    className="flex flex-1 min-h-0 flex-col gap-0 overflow-hidden"
                  >
                    <TabsList className="shrink-0 w-full justify-start overflow-x-auto rounded-b-none border-b border-border">
                      {allTabs.map((tab) => (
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
                                closeTerminal(tab.id);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.stopPropagation();
                                  closeTerminal(tab.id);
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
                    {allTabs.map((tab) => (
                      <TabsContent
                        key={tab.id}
                        value={tab.id}
                        keepMounted
                        className="flex-1 min-h-0 overflow-hidden p-1"
                      >
                        <Terminal
                          sessionId={launch.sessionId}
                          service={tab.service}
                          termId={tab.id}
                          autoFocus={tab.id === focusTermId}
                          onStatus={handleStatus(tab.id)}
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
