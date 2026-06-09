import { Link, useMatches, useNavigate } from "@tanstack/react-router";
import { apiFetch } from "@/lib/api";
import { useActiveSession } from "@/lib/session-context";
import {
  authClient,
  canTeach,
  isAdmin,
  isStudent,
  roleLabel as getRoleLabel,
  signOut,
} from "@/lib/auth";
import type { TutorialMeta, ActiveSessionSummary } from "@/types";
import { useCallback, useEffect, useState } from "react";
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuAction,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { SidebarSeparator } from "@/components/ui/sidebar";
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  HomeIcon,
  PanelLeftIcon,
  CopyIcon,
  CheckIcon,
  ActivityIcon,
  BookOpenIcon,
  GraduationCapIcon,
  LogOutIcon,
  ShieldIcon,
  Trash2Icon,
  Loader2Icon,
} from "lucide-react";
import { ModeToggle } from "./mode-toggle";

function buildProxyUrl(
  service: string,
  port: number,
  proxyConfig: {
    hostEnabled: boolean;
    hostDomain: string;
    backendPort: number;
    shortSessionId: string;
  },
): string | null {
  if (!proxyConfig.hostEnabled) return null;
  const subdomain = `${service}-${port}-${proxyConfig.shortSessionId}.${proxyConfig.hostDomain}`;
  // In dev the SPA is served by Vite, which can't proxy wildcard subdomains, so
  // point straight at the backend over http. In production the SPA is served
  // same-origin behind the reverse proxy, so reuse the page's scheme + port
  // (https/443) instead of the backend's internal port.
  if (import.meta.env.DEV) {
    return `http://${subdomain}:${proxyConfig.backendPort}/`;
  }
  const { protocol, port: pagePort } = window.location;
  return `${protocol}//${subdomain}${pagePort ? `:${pagePort}` : ""}/`;
}

function SessionCopyButton({ sessionId }: { sessionId: string }) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    navigator.clipboard.writeText(sessionId).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <SidebarMenuItem>
      <SidebarMenuButton onClick={copy} tooltip="Copy session ID">
        {copied ? (
          <CheckIcon className="size-4 text-green-500" />
        ) : (
          <CopyIcon className="size-4" />
        )}
        <span className="font-mono text-xs">{sessionId.slice(0, 8)}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

const STATUS_DOT: Record<ActiveSessionSummary["status"], string> = {
  creating: "bg-sky-500 animate-pulse",
  running: "bg-green-500",
  suspended: "bg-amber-500",
  stopped: "bg-muted-foreground",
};

// One active tutorial in the sidebar: collapsible, with a status dot, the proxy
// links to its exposed ports, and a Stop action. The name links to the tutorial
// (which auto-resumes a suspended/stopped session on open).
function ActiveSessionItem({
  session,
  title,
  isActive,
  onChanged,
}: {
  session: ActiveSessionSummary;
  title: string;
  isActive: boolean;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const stop = () => {
    setBusy(true);
    apiFetch(`/sessions/${session.id}/delete`, { method: "POST" })
      .catch(() => {
        /* surface nothing — refetch reflects reality */
      })
      .finally(() => {
        onChanged();
        // If we're viewing the tutorial we just stopped, leave for the list.
        if (isActive) navigate({ to: "/tutorials" });
        setBusy(false);
      });
  };

  const statusLabel =
    session.status === "creating"
      ? "Creating"
      : session.status === "suspended"
        ? "Suspended"
        : session.status === "stopped"
          ? "Stopped"
          : null;

  return (
    <Collapsible defaultOpen>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={isActive}
          tooltip={statusLabel ? `${title} · ${statusLabel}` : title}
          render={
            <Link to="/tutorials/$slug" params={{ slug: session.slug }} />
          }
        >
          <span
            className={`size-1.5 shrink-0 rounded-full ${STATUS_DOT[session.status]}`}
          />
          <span className="truncate">{title}</span>
          {statusLabel && (
            <span className="ml-auto text-[10px] uppercase tracking-wide text-muted-foreground">
              {statusLabel}
            </span>
          )}
        </SidebarMenuButton>
        <CollapsibleTrigger
          render={
            <SidebarMenuAction aria-label="Toggle session services">
              <ChevronRightIcon className="transition-transform [[data-open]_&]:rotate-90" />
            </SidebarMenuAction>
          }
        />
        <CollapsibleContent>
          <SidebarMenuSub>
            <SessionCopyButton sessionId={session.id} />
            {session.proxyConfig.hostEnabled &&
              session.exposedPorts.map((ep) => {
                const url = buildProxyUrl(
                  ep.service,
                  ep.port,
                  session.proxyConfig,
                );
                if (!url) return null;
                return (
                  <SidebarMenuSubItem key={`${ep.service}:${ep.port}`}>
                    <SidebarMenuSubButton
                      render={
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                        />
                      }
                    >
                      <ExternalLinkIcon className="size-3" />
                      <span>
                        {ep.service}:{ep.port}
                      </span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                );
              })}
            <SidebarMenuSubItem>
              <SidebarMenuSubButton
                render={<button type="button" />}
                onClick={stop}
                aria-disabled={busy}
                className="w-full text-destructive"
              >
                {busy ? (
                  <Loader2Icon className="size-3 animate-spin" />
                ) : (
                  <Trash2Icon className="size-3" />
                )}
                <span>{busy ? "Stopping…" : "Stop tutorial"}</span>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

export function AppSidebar() {
  const [tutorials, setTutorials] = useState<TutorialMeta[]>([]);
  const matches = useMatches();
  const lastMatch = matches[matches.length - 1];
  const currentPath = lastMatch?.fullPath ?? "";
  const params =
    lastMatch && "params" in lastMatch
      ? (lastMatch.params as Record<string, string>)
      : undefined;
  const { activeSession, setActiveSession } = useActiveSession();
  const [activeSessions, setActiveSessions] = useState<ActiveSessionSummary[]>(
    [],
  );
  const { toggleSidebar } = useSidebar();
  const navigate = useNavigate();
  const { data: session } = authClient.useSession();
  const user = session?.user;
  const teacher = canTeach(user);
  const admin = isAdmin(user);

  useEffect(() => {
    apiFetch<TutorialMeta[]>("/tutorials")
      .then(setTutorials)
      .catch(() => {
        /* non-critical — homepage loader handles error case */
      });
  }, [session?.user?.id]);

  // The user's live sessions drive the "Active" group. Refetch on navigation
  // and whenever a tutorial is (re)launched (activeSession context changes).
  const refreshActiveSessions = useCallback(() => {
    apiFetch<ActiveSessionSummary[]>("/sessions/mine")
      .then(setActiveSessions)
      .catch((e) => {
        console.error("error in refreshActiveSessions", e);
      });
  }, []);
  useEffect(() => {
    refreshActiveSessions();
  }, [
    refreshActiveSessions,
    currentPath,
    activeSession?.sessionId,
    session?.user?.id,
  ]);

  // Live updates via SSE so status transitions (running → suspended → stopped)
  // and external teardowns (idle sweep, class end) reflect without polling.
  // EventSource auto-reconnects; same-origin cookies authenticate the stream.
  useEffect(() => {
    if (!session?.user?.id) return;
    const es = new EventSource("/api/sessions/events", {
      withCredentials: true,
    });
    es.addEventListener("sessions", () => refreshActiveSessions());
    return () => es.close();
  }, [refreshActiveSessions, session?.user?.id]);

  const logout = () => {
    setActiveSession(null);
    // A student's anonymous account is unreachable after sign-out, so tear down
    // their containers first. Registered users keep theirs (resumed on login).
    const cleanup = isStudent(user)
      ? apiFetch("/sessions/mine/teardown", { method: "POST" }).catch(() => {})
      : Promise.resolve();
    cleanup.finally(() => signOut().finally(() => navigate({ to: "/login" })));
  };

  const tutorialTitle = (slug: string) =>
    tutorials.find((t) => t.slug === slug)?.title ?? slug;

  const userName = user?.name ?? "Account";
  const roleLabel = getRoleLabel(user);
  const initials =
    userName
      .split(/[\s-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "U";

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              render={<Link to="/" />}
              tooltip="Demoer"
              className="h-auto group-data-[collapsible=icon]:p-2!"
            >
              <HomeIcon className="hidden size-4 group-data-[collapsible=icon]:block" />
              <img
                src="/logo.png"
                alt="University at Buffalo — Center for Computational Research"
                className="h-8 w-auto object-contain group-data-[collapsible=icon]:hidden"
              />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={currentPath === "/"}
                  tooltip="Home"
                  render={<Link to="/" />}
                >
                  <HomeIcon className="size-4" />
                  <span>Home</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>Tutorials</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={
                    currentPath === "/tutorials/" ||
                    currentPath === "/tutorials"
                  }
                  tooltip="Browse tutorials"
                  render={<Link to="/tutorials" />}
                >
                  <BookOpenIcon className="size-4" />
                  <span>Browse tutorials</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>

            {activeSessions.length > 0 && (
              <>
                <SidebarGroupLabel className="mt-2">Active</SidebarGroupLabel>
                <SidebarMenu>
                  {activeSessions.map((s) => (
                    <ActiveSessionItem
                      key={s.id}
                      session={s}
                      title={tutorialTitle(s.slug)}
                      isActive={
                        currentPath === "/tutorials/$slug" &&
                        params?.slug === s.slug
                      }
                      onChanged={refreshActiveSessions}
                    />
                  ))}
                </SidebarMenu>
              </>
            )}
          </SidebarGroupContent>
        </SidebarGroup>

        {teacher && (
          <SidebarGroup>
            <SidebarGroupLabel>Teaching</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={currentPath.startsWith("/classes")}
                    tooltip="Classes"
                    render={<Link to="/classes" />}
                  >
                    <GraduationCapIcon className="size-4" />
                    <span>Classes</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={currentPath === "/status"}
                    tooltip="Status"
                    render={<Link to="/status" />}
                  >
                    <ActivityIcon className="size-4" />
                    <span>Status</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {admin && (
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={currentPath === "/admin"}
                      tooltip="Users"
                      render={<Link to="/admin" />}
                    >
                      <ShieldIcon className="size-4" />
                      <span>Users</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter>
        {user && (
          <SidebarMenu>
            <SidebarMenuItem>
              {/* User identity — its own non-interactive field. */}
              <SidebarMenuButton
                size="lg"
                tooltip={`${userName} · ${roleLabel}`}
                render={<div />}
                className="cursor-default hover:bg-transparent active:bg-transparent"
              >
                <Avatar className="size-8 rounded-lg">
                  <AvatarFallback className="rounded-lg text-xs font-medium">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left leading-tight">
                  <span className="truncate text-sm font-medium">
                    {userName}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {roleLabel}
                  </span>
                </div>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton onClick={logout} tooltip="Sign out">
                <LogOutIcon className="size-4" />
                <span>Sign out</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
        <SidebarSeparator className="mx-0" />
        <SidebarMenu>
          <div className="flex justify-between">
            <SidebarMenuItem>
              <SidebarMenuButton
                onClick={toggleSidebar}
                tooltip="Toggle sidebar"
              >
                <PanelLeftIcon className="size-4" />
                <span>Collapse</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <ModeToggle />
          </div>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
