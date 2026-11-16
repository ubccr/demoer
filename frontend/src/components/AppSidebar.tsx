import { Link, useMatches, useNavigate } from "@tanstack/react-router";
import { apiFetch, apiPost } from "@/lib/api";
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
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { subscribeSessionEvents } from "@/lib/session-events";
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
  SidebarTrigger,
  SidebarMenuBadge,
} from "@/components/ui/sidebar";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import {
  ChevronRightIcon,
  ChevronsUpDownIcon,
  ExternalLinkIcon,
  HomeIcon,
  ActivityIcon,
  ListIcon,
  BookOpenIcon,
  GraduationCapIcon,
  PencilRulerIcon,
  LogOutIcon,
  ShieldIcon,
  SunIcon,
  MoonIcon,
  MonitorIcon,
  BookOpenText,
  SparklesIcon,
} from "lucide-react";
import { useTheme } from "@/components/theme-provider";
import { WelcomeTour } from "@/components/WelcomeTour";

// Shown once per browser on first login; also reopenable from the account menu.
const TOUR_SEEN_KEY = "demoer.tourSeen";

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
  // In dev Vite cannot proxy wildcard subdomains, so go straight to the backend over http. In production reuse the page's scheme and port.
  if (import.meta.env.DEV) {
    return `http://${subdomain}:${proxyConfig.backendPort}/`;
  }
  const { protocol, port: pagePort } = window.location;
  return `${protocol}//${subdomain}${pagePort ? `:${pagePort}` : ""}/`;
}

const STATUS_DOT: Record<ActiveSessionSummary["status"], string> = {
  creating: "bg-sky-500 animate-pulse",
  running: "bg-green-500",
  suspended: "bg-amber-500",
  stopped: "bg-muted-foreground",
  stopping: "bg-destructive animate-pulse",
};

function ActiveSessionItem({
  session,
  title,
  isActive,
}: {
  session: ActiveSessionSummary;
  title: string;
  isActive: boolean;
}) {
  const statusLabel =
    session.status === "creating"
      ? "Creating"
      : session.status === "stopping"
        ? "Stopping"
        : session.status === "suspended"
          ? "Suspended"
          : session.status === "stopped"
            ? "Stopped"
            : null;

  // While tearing down, the session can't be opened — disable navigation.
  const stopping = session.status === "stopping";

  return (
    <Collapsible defaultOpen>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={isActive}
          tooltip={statusLabel ? `${title} · ${statusLabel}` : title}
          aria-disabled={stopping}
          className={stopping ? "pointer-events-none opacity-60" : undefined}
          render={
            stopping ? (
              <span />
            ) : (
              <Link to="/tutorials/$slug" params={{ slug: session.slug }} />
            )
          }
        >
          <BookOpenText />
          <span className="truncate group-data-[collapsible=icon]:hidden">
            {title}
          </span>
          <div className="ml-auto flex align-middle justify-center gap-1">
            {statusLabel && (
              <span className="text-[10px] my-auto uppercase tracking-wide text-muted-foreground group-data-[collapsible=icon]:hidden">
                {statusLabel}
              </span>
            )}

            <span
              className={`size-1.5 shrink-0 rounded-full my-auto ${STATUS_DOT[session.status]} group-data-[collapsible=icon]:hidden`}
            />
          </div>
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
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

export function AppSidebar() {
  const matches = useMatches();
  const lastMatch = matches[matches.length - 1];
  const currentPath = lastMatch?.fullPath ?? "";
  const params =
    lastMatch && "params" in lastMatch
      ? (lastMatch.params as Record<string, string>)
      : undefined;
  const { setActiveSession } = useActiveSession();
  const { toggleSidebar, state, isMobile } = useSidebar();
  const { theme, setTheme } = useTheme();
  const navigate = useNavigate();
  const { data: session } = authClient.useSession();
  const user = session?.user;
  const teacher = canTeach(user);
  const admin = isAdmin(user);
  const [tourOpen, setTourOpen] = useState(false);

  // Auto-open the getting-started guide the first time a user lands here.
  useEffect(() => {
    if (!user?.id) return;
    if (localStorage.getItem(TOUR_SEEN_KEY)) return;
    localStorage.setItem(TOUR_SEEN_KEY, "1");
    setTourOpen(true);
  }, [user?.id]);

  const queryClient = useQueryClient();
  const userId = session?.user?.id;
  // Only for the titles of running sessions; the tutorial list page has its own loader.
  const { data: tutorials = [] } = useQuery({
    queryKey: ["tutorials", userId],
    queryFn: () => apiFetch<TutorialMeta[]>("/tutorials"),
    enabled: !!userId,
  });
  const { data: activeSessions = [] } = useQuery({
    queryKey: ["sessions", "mine", userId],
    queryFn: () => apiFetch<ActiveSessionSummary[]>("/sessions/mine"),
    enabled: !!userId,
  });

  // The stream reports every change to the list, including an idle suspend and a teardown from another tab, so nothing polls.
  useEffect(() => {
    if (!userId) return;
    return subscribeSessionEvents("sessions", () => {
      void queryClient.invalidateQueries({ queryKey: ["sessions", "mine"] });
    });
  }, [userId, queryClient]);

  const logout = () => {
    setActiveSession(null);
    // A student's anonymous account is unreachable after sign-out, so tear down their containers first. Registered users keep theirs (resumed on login).
    const cleanup = isStudent(user)
      ? apiPost("/sessions/mine/teardown").catch(() => {})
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
            <img
              src="/logo.png"
              alt="University at Buffalo — Center for Computational Research"
              className="h-8 p-1 w-auto object-contain group-data-[collapsible=icon]:hidden"
            />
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
                    isActive={currentPath.startsWith("/authoring")}
                    tooltip="Tutorials"
                    render={<Link to="/authoring" />}
                  >
                    <PencilRulerIcon className="size-4" />
                    <span>Tutorials</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {admin && (
          <SidebarGroup>
            <SidebarGroupLabel>Admin</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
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
                <SidebarMenuItem>
                  <SidebarMenuButton
                    isActive={currentPath === "/events"}
                    tooltip="Events"
                    render={<Link to="/events" />}
                  >
                    <ListIcon className="size-4" />
                    <span>Events</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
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
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter>
        {user && (
          <SidebarMenu>
            <SidebarMenuItem>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <SidebarMenuButton
                      size="lg"
                      tooltip={`${userName} · ${roleLabel}`}
                      className="data-[popup-open]:bg-sidebar-accent data-[popup-open]:text-sidebar-accent-foreground"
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
                      <ChevronsUpDownIcon className="ml-auto size-4" />
                    </SidebarMenuButton>
                  }
                />
                <DropdownMenuContent
                  className="min-w-56 rounded-lg"
                  side={isMobile ? "bottom" : "right"}
                  align="end"
                  sideOffset={4}
                >
                  <DropdownMenuGroup>
                    <DropdownMenuLabel className="p-0 font-normal">
                      <div className="flex items-center gap-2 px-1.5 py-1.5 text-left">
                        <Avatar className="size-8 rounded-lg">
                          <AvatarFallback className="rounded-lg text-xs font-medium">
                            {initials}
                          </AvatarFallback>
                        </Avatar>
                        <div className="grid flex-1 leading-tight">
                          <span className="truncate text-sm font-medium">
                            {userName}
                          </span>
                          <span className="truncate text-xs text-muted-foreground">
                            {roleLabel}
                          </span>
                        </div>
                      </div>
                    </DropdownMenuLabel>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setTourOpen(true)}>
                    <SparklesIcon className="size-4" />
                    Getting started
                  </DropdownMenuItem>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      {theme === "dark" ? (
                        <MoonIcon className="size-4" />
                      ) : theme === "light" ? (
                        <SunIcon className="size-4" />
                      ) : (
                        <MonitorIcon className="size-4" />
                      )}
                      Theme
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuRadioGroup
                        value={theme}
                        onValueChange={(value) =>
                          setTheme(value as "light" | "dark" | "system")
                        }
                      >
                        <DropdownMenuRadioItem value="light">
                          <SunIcon className="size-4" />
                          Light
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="dark">
                          <MoonIcon className="size-4" />
                          Dark
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="system">
                          <MonitorIcon className="size-4" />
                          System
                        </DropdownMenuRadioItem>
                      </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={logout}>
                    <LogOutIcon className="size-4" />
                    Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
      </SidebarFooter>
      <WelcomeTour open={tourOpen} onOpenChange={setTourOpen} />
    </Sidebar>
  );
}
