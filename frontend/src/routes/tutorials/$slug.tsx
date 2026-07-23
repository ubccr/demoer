import { useCallback, useEffect, useRef, useState } from "react";
import type { ComponentPropsWithoutRef } from "react";
import {
  createFileRoute,
  Link,
  notFound,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { z } from "zod";
import { toast } from "sonner";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkAlert } from "remark-github-blockquote-alert";
import rehypeExternalLinks from "rehype-external-links";
import { Terminal } from "@/components/Terminal";
import type { TerminalConnState } from "@/components/Terminal";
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
  CopyIcon,
  CheckIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";

const searchSchema = z.object({
  page: z.number().int().min(1).catch(1),
  service: z.string().optional().catch(undefined),
  session: z.string().optional().catch(undefined),
});

type SearchParams = z.infer<typeof searchSchema>;

// Fenced code blocks render as <pre><code>…</code></pre>; this wraps the <pre> with
// a hover-revealed copy button that grabs the rendered text straight from the DOM.
function CodeBlock({ children, ...props }: ComponentPropsWithoutRef<"pre">) {
  const preRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    const text = preRef.current?.textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can reject (insecure context / denied permission); ignore.
    }
  }

  return (
    <div className="group relative">
      <pre ref={preRef} {...props}>
        {children}
      </pre>
      <Button
        type="button"
        size="icon"
        variant="secondary"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy code"}
        title={copied ? "Copied" : "Copy code"}
        className="absolute right-2 top-2 size-7 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
      >
        {copied ? (
          <CheckIcon className="size-3.5" />
        ) : (
          <CopyIcon className="size-3.5" />
        )}
      </Button>
    </div>
  );
}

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

// A single terminal tab. Base tabs (one per compose service) are non-closable;
// extra tabs are user-added shells into a chosen service and can be closed. Each
// tab id keys both its <Terminal> instance and its connection-state entry, so two
// shells into the same service stay distinct.
type TermTab = {
  id: string;
  service: string | undefined;
  label: string;
  closable: boolean;
};

// Layout preference: "auto" follows the viewport (vertical on narrow screens),
// while an explicit choice overrides it. Persisted across reloads; panel sizes
// and the tutorial's collapsed state are persisted separately via useDefaultLayout.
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

// Collapse docker-compose pull output the way the docker CLI does: one line per
// layer/image/container, keyed by its leading id, so repeated progress updates
// rewrite their row in place instead of scrolling forever.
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
  // Live docker-pull output shown while the session is being created; cleared
  // (unmounted) once the terminal takes over.
  const [pullLog, setPullLog] = useState<Map<string, string>>(() => new Map());
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState<null | "reset">(null);
  // User-added terminals (extra shells beyond the one-per-service base tabs) and
  // the id of the currently selected tab. Reset whenever the session relaunches.
  const [extraTerms, setExtraTerms] = useState<TermTab[]>([]);
  const [activeTab, setActiveTab] = useState<string | undefined>(undefined);
  // The tab to give keyboard focus on mount — set when the user adds a terminal
  // so the new shell is ready to type into. Only that Terminal reads it (at mount).
  const [focusTermId, setFocusTermId] = useState<string | undefined>(undefined);
  const { setActiveSession } = useActiveSession();

  // --- Layout: collapsible tutorial pane + horizontal/vertical split ---
  // Panel sizes and the tutorial's collapsed state are persisted (and restored
  // on mount) by useDefaultLayout; the orientation preference is persisted below.
  const tutorialPanelRef = usePanelRef();
  // Scroll container for the markdown page; reset to top when the page changes.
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

  // While in "auto" mode, track the viewport so the split follows narrow/wide screens live.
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

  // Each page swaps content into the same scroll container, which keeps its
  // scrollTop from the previous page. Snap back to the top on page change.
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
      // Record the session in the URL. We intentionally do NOT seed `service`
      // here: leaving it empty makes the selection effect default to the first
      // tab. An explicit `?service=` (deep link / restored URL) is still honored.
      navigate({
        search: (prev: SearchParams) => ({
          ...prev,
          session: result.sessionId,
        }),
        replace: true,
      });
    };

    // Subscribe to a launch progress stream (by launchId or sessionId). Buffered
    // history replays on connect, so a returning client sees the messages so far.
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

    // A session is mid-creation (typically a launch we navigated away from).
    // Follow its durable sessionId stream — replaying messages so far — and finish
    // once it reports ready (re-fetch the now-running session) or errors.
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

        // Fresh launch: open the progress stream first, then POST with its id so
        // the backend can report download/extract/start steps as they happen.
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
    // Intentionally no cleanup: the active session persists in the sidebar
    // after leaving the tutorial page so the user can navigate back to it.
    // It's replaced when another tutorial launches and cleared on sign-out.
  }, [launch.status, tutorial.slug]);

  // Report the reader's current tutorial page (1-based) to the backend so it's
  // stored on the live session and shown on the admin status page. Fires when
  // the session goes live (initial page) and on each page navigation.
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

  // Ids of the base tabs, read by syncTerminals below (which is defined before
  // baseTabs exists). Refreshed each render, so reads are always current.
  const baseTabIdsRef = useRef<string[]>([]);
  // Every termId the server has ever reported. A tab is only pruned once it has
  // been confirmed: a terminal the user just added exists as a tab before its
  // exec does, and a sync racing the WebSocket must not yank it.
  const confirmedTermIds = useRef<Set<string>>(new Set());

  // Reconcile the tab bar against the session's live terminals, in both
  // directions: adopt shells this client doesn't know about (a reload, or a tab
  // opened in another browser tab) and drop tabs whose shell is gone. Execs
  // outlive the WebSocket, so the server's list — not local state — is the truth.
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
          // Number new tabs per service, the way addTerminal does — the base tab
          // is implicitly (1), so extras start at (2). Counting across the whole
          // list instead would label one extra `app` and one extra `db` as
          // "app (2)" and "db (3)".
          // Keyed loosely because a base-less tab can carry an undefined service.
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

        // Drop status for pruned tabs so a departed terminal's last state doesn't
        // keep dragging the connection banner down.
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

  // Sync on mount, then whenever the server says this session's terminal set
  // changed. Without the stream a shell opened or closed in another browser tab
  // wouldn't surface here until a reload.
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

  // Live terminal connection state, keyed by tab id so each terminal (including
  // multiple shells into the same service) tracks independently. Drives the
  // status label above the terminal.
  const [connByService, setConnByService] = useState<
    Record<string, TerminalConnState>
  >({});

  // Base tabs come straight from the launched services (one shell each); when a
  // tutorial exposes no named service we still show a single primary terminal.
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

  // Services a new terminal can open into. Falls back to the primary when the
  // tutorial has no explicitly named services.
  const addableServices: string[] =
    launch.status === "ready"
      ? launch.services && launch.services.length > 0
        ? launch.services
        : launch.primary
          ? [launch.primary]
          : []
      : [];

  // The selected tab, derived every render so the controlled <Tabs> always has a
  // defined value from the first paint (an undefined value makes Base UI treat
  // the tabs as uncontrolled and select nothing). Prefer an explicit user
  // selection, else the service in the URL (a deep link), else the first tab.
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
    // Number the new shell after the base tab plus any existing extras for it.
    const nth = extraTerms.filter((t) => t.service === service).length + 2;
    setExtraTerms((prev) => [
      ...prev,
      { id, service, label: `${service} (${nth})`, closable: true },
    ]);
    setActiveTab(id);
    setFocusTermId(id);
  };

  // Drop an extra tab from the UI. Says nothing about the server-side shell —
  // callers decide whether it also needs tearing down.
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
    // Closing a tab is deliberate, so tear the shell down server-side. Merely
    // unmounting (navigating away) leaves it running to reattach to later.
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
    // The shell exited, or the terminal was closed somewhere else — another
    // browser tab on the same session, or a teardown. Extra tabs are disposable,
    // so retire the tab instead of leaving a dead terminal sitting in the bar;
    // without this it lingers until the page is reloaded. Base tabs stay put so
    // the connection banner can still report the state.
    if (state === "ended" && extraTerms.some((t) => t.id === key)) {
      forgetTerminal(key);
    }
  };

  const conns = Object.values(connByService);
  // Reconnecting outranks open: with several terminals up, a dropped one is the
  // thing worth surfacing. "closed" stays last so one exited shell doesn't
  // report the whole session as down.
  const connState: TerminalConnState | undefined = conns.includes("reconnecting")
    ? "reconnecting"
    : conns.includes("open")
      ? "open"
      : conns.includes("connecting")
        ? "connecting"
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
    // Optimistically clear the session and leave the page right away; the
    // container teardown runs in the background. The sidebar's session list
    // reflects the real state on its next refresh (navigation + SSE).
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
              <article className="prose prose-sm dark:prose-invert max-w-none">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkAlert]}
                  rehypePlugins={[
                    // Open external links in a new tab; in-page anchors and
                    // footnotes are left as same-tab. rel guards against
                    // reverse-tabnabbing / referrer leakage.
                    [
                      rehypeExternalLinks,
                      { target: "_blank", rel: ["noopener", "noreferrer"] },
                    ],
                  ]}
                  components={{ pre: CodeBlock }}
                >
                  {pageContent}
                </ReactMarkdown>
              </article>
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
              <span className={`text-xs ${connTone}`}>
                {launch.status === "ready" ? connLabel : ""}
              </span>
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
                  // Always render through Tabs — the tab bar shows even for a lone
                  // terminal, so the layout is consistent and adding a second shell
                  // doesn't suddenly reveal a bar (and never remounts the first).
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
