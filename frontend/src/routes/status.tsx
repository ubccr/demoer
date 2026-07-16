import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import { fetchSession, isAdmin } from "@/lib/auth";
import type { StatusResponse, SessionStatus, ContainerStatus } from "@/types";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  ContainerInspectDialog,
  type InspectTab,
} from "@/components/ContainerInspectDialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  RefreshCwIcon,
  CpuIcon,
  MemoryStickIcon,
  ServerIcon,
  UsersIcon,
  BoxIcon,
  ChevronRightIcon,
  CircleIcon,
  Trash2Icon,
  TerminalIcon,
  ScrollTextIcon,
} from "lucide-react";

export const Route = createFileRoute("/status")({
  beforeLoad: async () => {
    const session = await fetchSession();
    if (!session?.user) throw redirect({ to: "/login" });
    if (!isAdmin(session.user)) throw redirect({ to: "/" });
  },
  component: StatusPage,
});

const REFRESH_MS = 5000;

function formatBytes(bytes: number | null): string {
  if (bytes == null) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(value >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${Math.floor(seconds)}s`;
}

function ageFrom(unixSeconds: number): string {
  if (!unixSeconds) return "—";
  return formatDuration(Date.now() / 1000 - unixSeconds);
}

// Coarse capacity signal: green under 75%, amber under 90%, red beyond.
function capacityTone(pct: number): { label: string; className: string } {
  if (pct >= 90) return { label: "Critical", className: "text-destructive" };
  if (pct >= 75) return { label: "High", className: "text-amber-500" };
  return { label: "OK", className: "text-emerald-500" };
}

function MetricCard({
  icon,
  title,
  value,
  sub,
  pct,
}: {
  icon: React.ReactNode;
  title: string;
  value: string;
  sub?: string;
  pct?: number;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {title}
        </CardTitle>
        <span className="text-muted-foreground">{icon}</span>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
        {pct != null && <Progress value={Math.min(100, Math.max(0, pct))} />}
        {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
      </CardContent>
    </Card>
  );
}

const SESSION_GRID =
  "grid grid-cols-[1.25rem_1fr_8rem_7rem_3.5rem_5.5rem_3.5rem_2.5rem] items-center gap-3";

function SessionRow({
  session,
  onDelete,
}: {
  session: SessionStatus;
  onDelete: (session: SessionStatus) => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  // The container currently open in the inspect modal, plus which tab to show.
  const [inspect, setInspect] = useState<{
    container: ContainerStatus;
    tab: InspectTab;
  } | null>(null);
  const totalMem = session.containers.reduce(
    (sum, c) => sum + (c.memUsage ?? 0),
    0,
  );
  const hasMem = session.containers.some((c) => c.memUsage != null);
  const who = session.user?.name ?? "this session";

  return (
    <div className="border-b border-border last:border-0">
      <div className="relative">
        {/* Full-row overlay toggles the container detail. It sits behind the
            content (which is pointer-events-none) so clicks pass through, except
            for the delete action, which re-enables pointer events. */}
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? "Collapse session" : "Expand session"}
          className="absolute inset-0 w-full rounded-sm hover:bg-muted/50"
        />
        <div
          className={`${SESSION_GRID} pointer-events-none relative px-2 py-2 text-left text-sm`}
        >
          <ChevronRightIcon
            className={`size-4 text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`}
          />
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="truncate font-medium">
              {session.user ? (
                session.user.name
              ) : (
                <span className="text-muted-foreground">unknown</span>
              )}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              <span className="font-mono">{session.sessionId.slice(0, 8)}</span>
              {session.user && ` · ${session.user.role}`}
              {session.className && ` · ${session.className}`}
            </span>
          </span>
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="truncate">
              {session.slug ?? (
                <span className="text-muted-foreground">unknown</span>
              )}
            </span>
            {session.currentPage != null && (
              <span className="truncate text-xs text-muted-foreground">
                Page {session.currentPage}
              </span>
            )}
          </span>
          <span>
            {session.active ? (
              <Badge variant="default" className="gap-1">
                <CircleIcon className="size-2 fill-current" />
                In tutorial
              </Badge>
            ) : session.suspended ? (
              <Badge variant="secondary" className="gap-1 text-amber-500">
                <CircleIcon className="size-2 fill-current" />
                Suspended
              </Badge>
            ) : session.stopped ? (
              <Badge variant="outline">Stopped</Badge>
            ) : session.running ? (
              <Badge variant="secondary">Idle</Badge>
            ) : (
              <Badge variant="outline">Stopped</Badge>
            )}
          </span>
          <span className="tabular-nums">{session.containers.length}</span>
          <span className="tabular-nums">
            {hasMem ? formatBytes(totalMem) : "—"}
          </span>
          <span className="tabular-nums text-muted-foreground">
            {ageFrom(session.createdAt)}
          </span>
          <span className="pointer-events-auto justify-self-end">
            <ConfirmDialog
              trigger={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Delete session"
                  className="size-7 text-muted-foreground hover:text-destructive"
                >
                  <Trash2Icon className="size-4" />
                </Button>
              }
              title={`Delete ${who}?`}
              description="This permanently removes all containers and database records for this tutorial session. This can't be undone."
              confirmLabel="Delete session"
              destructive
              onConfirm={() => onDelete(session)}
            />
          </span>
        </div>
      </div>

      {open && (
        <div className="bg-muted/30 px-12 py-2">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Service</TableHead>
                <TableHead>Image</TableHead>
                <TableHead>State</TableHead>
                <TableHead className="text-right">CPU</TableHead>
                <TableHead className="text-right">Memory</TableHead>
                <TableHead className="text-right">Inspect</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {session.containers.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">
                    {c.service || "—"}
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">
                    {c.image}
                  </TableCell>
                  <TableCell>
                    <span className="text-xs text-muted-foreground">
                      {c.status || c.state}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c.cpuPercent != null ? `${c.cpuPercent.toFixed(1)}%` : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c.memUsage != null
                      ? `${formatBytes(c.memUsage)}${c.memLimit ? ` / ${formatBytes(c.memLimit)}` : ""}`
                      : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="View logs"
                        title="View logs"
                        className="size-7 text-muted-foreground"
                        onClick={() => setInspect({ container: c, tab: "logs" })}
                      >
                        <ScrollTextIcon className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Open terminal"
                        title="Open terminal"
                        className="size-7 text-muted-foreground"
                        onClick={() =>
                          setInspect({ container: c, tab: "terminal" })
                        }
                      >
                        <TerminalIcon className="size-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {inspect && (
        <ContainerInspectDialog
          container={inspect.container}
          initialTab={inspect.tab}
          open={!!inspect}
          onOpenChange={(o) => !o && setInspect(null)}
        />
      )}
    </div>
  );
}

function StatusPage() {
  const [data, setData] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<StatusResponse>("/status");
      setData(res);
      setError(null);
    } catch {
      setError("Failed to load status");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    timer.current = setInterval(load, REFRESH_MS);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [load]);

  const handleDelete = useCallback(
    async (session: SessionStatus) => {
      const who = session.user?.name ?? "session";
      try {
        await apiFetch(`/sessions/${session.sessionId}/delete`, {
          method: "POST",
        });
        toast.success(`Deleted ${who}'s session`);
        // Drop it from the table immediately; the next poll reconciles.
        setData((prev) =>
          prev
            ? {
                ...prev,
                sessions: prev.sessions.filter(
                  (s) => s.sessionId !== session.sessionId,
                ),
              }
            : prev,
        );
      } catch {
        toast.error("Failed to delete session");
        load();
      }
    },
    [load],
  );

  const host = data?.host;
  const memPct = host ? (host.memUsed / host.memTotal) * 100 : 0;
  // Load average relative to core count is a rough CPU saturation proxy.
  const loadPct = host ? (host.loadAvg[0] / host.cpuCount) * 100 : 0;
  const memTone = capacityTone(memPct);
  const loadTone = capacityTone(loadPct);

  const activeSessions = data?.sessions.filter((s) => s.active).length ?? 0;
  const runningSessions = data?.sessions.filter((s) => s.running).length ?? 0;

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-6xl px-6 py-8">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Status</h1>
            <p className="text-sm text-muted-foreground">
              {host
                ? `${host.hostname} · ${host.platform}/${host.arch}`
                : "Host & session overview"}
            </p>
          </div>
          <div className="flex items-center gap-3">
            {data && (
              <span className="text-xs text-muted-foreground">
                Updated {new Date(data.generatedAt).toLocaleTimeString()}
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={load}
              disabled={loading}
            >
              <RefreshCwIcon
                className={loading ? "size-4 animate-spin" : "size-4"}
              />
              Refresh
            </Button>
          </div>
        </div>

        {error && (
          <Card className="mb-6 border-destructive/50">
            <CardContent className="py-4 text-sm text-destructive">
              {error}
            </CardContent>
          </Card>
        )}

        {!data && !error && (
          <p className="text-sm text-muted-foreground">Loading status…</p>
        )}

        {data && (
          <>
            <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <MetricCard
                icon={<UsersIcon className="size-4" />}
                title="Users in tutorials"
                value={String(activeSessions)}
                sub={`${runningSessions} session${runningSessions === 1 ? "" : "s"} running`}
              />
              <MetricCard
                icon={<CpuIcon className="size-4" />}
                title="CPU load"
                value={host!.loadAvg[0].toFixed(2)}
                sub={`${host!.cpuCount} cores · ${loadTone.label} · 5m ${host!.loadAvg[1].toFixed(2)}`}
                pct={loadPct}
              />
              <MetricCard
                icon={<MemoryStickIcon className="size-4" />}
                title="Memory"
                value={`${formatBytes(host!.memUsed)}`}
                sub={`of ${formatBytes(host!.memTotal)} · ${memPct.toFixed(0)}% · ${memTone.label}`}
                pct={memPct}
              />
              <MetricCard
                icon={<ServerIcon className="size-4" />}
                title="Uptime"
                value={formatDuration(host!.uptime)}
                sub={`Docker ${data.docker.serverVersion}`}
              />
            </div>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <BoxIcon className="size-4" />
                  Sessions
                </CardTitle>
                <span className="text-sm text-muted-foreground">
                  {data.docker.containersRunning} containers running
                </span>
              </CardHeader>
              <CardContent>
                {data.sessions.length === 0 ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    No active tutorial sessions.
                  </p>
                ) : (
                  <div>
                    <div
                      className={`${SESSION_GRID} border-b border-border px-2 pb-2 text-xs font-medium text-muted-foreground`}
                    >
                      <span />
                      <span>User / session</span>
                      <span>Tutorial</span>
                      <span>Status</span>
                      <span>Cont.</span>
                      <span>Memory</span>
                      <span>Age</span>
                      <span />
                    </div>
                    {data.sessions.map((s) => (
                      <SessionRow
                        key={s.sessionId}
                        session={s}
                        onDelete={handleDelete}
                      />
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </main>
    </div>
  );
}
