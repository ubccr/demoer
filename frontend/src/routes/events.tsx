import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, redirect } from "@tanstack/react-router";
import {
  type ColumnDef,
  type SortingState,
  type FilterFn,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { apiFetch } from "@/lib/api";
import { fetchSession, isAdmin } from "@/lib/auth";
import type { ActivityEvent, ActivityEventType, EventsResponse } from "@/types";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  ActivityIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronsUpDownIcon,
  RefreshCwIcon,
  LogInIcon,
  PlayIcon,
  CheckCircleIcon,
  PauseIcon,
  SquareIcon,
  RotateCcwIcon,
  Trash2Icon,
  FilePlusIcon,
  PencilIcon,
  GlobeIcon,
  EyeOffIcon,
  ContainerIcon,
  ImagePlusIcon,
} from "lucide-react";

export const Route = createFileRoute("/events")({
  beforeLoad: async () => {
    const session = await fetchSession();
    if (!session?.user) throw redirect({ to: "/login" });
    if (!isAdmin(session.user)) throw redirect({ to: "/" });
  },
  component: EventsPage,
});

const REFRESH_MS = 5000;

// Display metadata per event type: a human label, a badge tone, and an icon.
// `variant` maps to the Badge variants; colour classes tint the muted ones.
const EVENT_META: Record<
  ActivityEventType,
  { label: string; icon: React.ReactNode; className: string }
> = {
  "user.join": {
    label: "Joined",
    icon: <LogInIcon className="size-3" />,
    className: "text-sky-500",
  },
  "tutorial.start": {
    label: "Started tutorial",
    icon: <PlayIcon className="size-3" />,
    className: "text-emerald-500",
  },
  "tutorial.ready": {
    label: "Tutorial ready",
    icon: <CheckCircleIcon className="size-3" />,
    className: "text-emerald-500",
  },
  "tutorial.resume": {
    label: "Resumed",
    icon: <PlayIcon className="size-3" />,
    className: "text-emerald-500",
  },
  "tutorial.pause": {
    label: "Paused",
    icon: <PauseIcon className="size-3" />,
    className: "text-amber-500",
  },
  "tutorial.stop": {
    label: "Stopped",
    icon: <SquareIcon className="size-3" />,
    className: "text-amber-500",
  },
  "tutorial.reset": {
    label: "Reset",
    icon: <RotateCcwIcon className="size-3" />,
    className: "text-muted-foreground",
  },
  "tutorial.delete": {
    label: "Deleted",
    icon: <Trash2Icon className="size-3" />,
    className: "text-destructive",
  },
  // Authoring. These describe edits to a tutorial's definition rather than a
  // learner running one, so they use a distinct violet tone.
  "tutorial.create": {
    label: "Tutorial created",
    icon: <FilePlusIcon className="size-3" />,
    className: "text-violet-500",
  },
  "tutorial.update": {
    label: "Tutorial edited",
    icon: <PencilIcon className="size-3" />,
    className: "text-violet-500",
  },
  "tutorial.publish": {
    label: "Published",
    icon: <GlobeIcon className="size-3" />,
    className: "text-violet-500",
  },
  "tutorial.unpublish": {
    label: "Unpublished",
    icon: <EyeOffIcon className="size-3" />,
    className: "text-muted-foreground",
  },
  "compose.save": {
    label: "Compose saved",
    icon: <ContainerIcon className="size-3" />,
    className: "text-violet-500",
  },
  "asset.upload": {
    label: "Image added",
    icon: <ImagePlusIcon className="size-3" />,
    className: "text-violet-500",
  },
  "asset.delete": {
    label: "Image removed",
    icon: <Trash2Icon className="size-3" />,
    className: "text-muted-foreground",
  },
};

const EVENT_TYPES = Object.keys(EVENT_META) as ActivityEventType[];

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });
}

function relativeTime(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function EventBadge({ type }: { type: ActivityEventType }) {
  const meta = EVENT_META[type] ?? {
    label: type,
    icon: null,
    className: "text-muted-foreground",
  };
  return (
    <Badge variant="outline" className={`gap-1 ${meta.className}`}>
      {meta.icon}
      {meta.label}
    </Badge>
  );
}

// Case-insensitive substring match across the fields a person would search by.
const globalFilterFn: FilterFn<ActivityEvent> = (row, _columnId, value) => {
  const needle = String(value).toLowerCase().trim();
  if (!needle) return true;
  const e = row.original;
  const hay = [
    EVENT_META[e.type]?.label ?? e.type,
    e.userName,
    e.userRole,
    e.slug,
    e.sessionId,
    e.detail,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(needle);
};

function SortHeader({
  label,
  sorted,
  onToggle,
}: {
  label: string;
  sorted: false | "asc" | "desc";
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex items-center gap-1 hover:text-foreground"
    >
      {label}
      {sorted === "asc" ? (
        <ArrowUpIcon className="size-3" />
      ) : sorted === "desc" ? (
        <ArrowDownIcon className="size-3" />
      ) : (
        <ChevronsUpDownIcon className="size-3 opacity-50" />
      )}
    </button>
  );
}

function EventsPage() {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [generatedAt, setGeneratedAt] = useState<number | null>(null);
  const [sorting, setSorting] = useState<SortingState>([
    { id: "at", desc: true },
  ]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState<ActivityEventType | "all">(
    "all",
  );
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<EventsResponse>("/events");
      setEvents(res.events);
      setGeneratedAt(res.generatedAt);
      setError(null);
    } catch {
      setError("Failed to load events");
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

  const columns = useMemo<ColumnDef<ActivityEvent>[]>(
    () => [
      {
        accessorKey: "at",
        header: "Time",
        cell: ({ getValue }) => {
          const ms = getValue<number>();
          return (
            <div className="flex flex-col leading-tight">
              <span className="tabular-nums">{formatTime(ms)}</span>
              <span className="text-xs text-muted-foreground">
                {formatDate(ms)} · {relativeTime(ms)}
              </span>
            </div>
          );
        },
      },
      {
        accessorKey: "type",
        header: "Event",
        cell: ({ getValue }) => (
          <EventBadge type={getValue<ActivityEventType>()} />
        ),
        filterFn: (row, id, value) =>
          value === "all" || row.getValue(id) === value,
      },
      {
        id: "user",
        accessorFn: (e) => e.userName ?? "",
        header: "User",
        cell: ({ row }) => {
          const e = row.original;
          return e.userName ? (
            <div className="flex flex-col leading-tight">
              <span className="font-medium">{e.userName}</span>
              {e.userRole && (
                <span className="text-xs text-muted-foreground">
                  {e.userRole}
                </span>
              )}
            </div>
          ) : (
            <span className="text-muted-foreground">—</span>
          );
        },
      },
      {
        accessorKey: "slug",
        header: "Tutorial",
        cell: ({ getValue }) => {
          const slug = getValue<string | null>();
          return slug ? (
            <span>{slug}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          );
        },
      },
      {
        accessorKey: "sessionId",
        header: "Session",
        enableSorting: false,
        cell: ({ getValue }) => {
          const id = getValue<string | null>();
          return id ? (
            <span className="font-mono text-xs text-muted-foreground">
              {id.slice(0, 8)}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          );
        },
      },
      {
        accessorKey: "detail",
        header: "Detail",
        enableSorting: false,
        cell: ({ getValue }) => {
          const detail = getValue<string | null>();
          return detail ? (
            <span className="text-xs text-muted-foreground">{detail}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          );
        },
      },
    ],
    [],
  );

  const columnFilters = useMemo(
    () => (typeFilter === "all" ? [] : [{ id: "type", value: typeFilter }]),
    [typeFilter],
  );

  const table = useReactTable({
    data: events,
    columns,
    state: { sorting, globalFilter, columnFilters },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });

  const rows = table.getRowModel().rows;

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-6xl px-6 py-8">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Events</h1>
            <p className="text-sm text-muted-foreground">
              In-memory activity log · cleared on restart
            </p>
          </div>
          <div className="flex items-center gap-3">
            {generatedAt && (
              <span className="text-xs text-muted-foreground">
                Updated {new Date(generatedAt).toLocaleTimeString()}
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

        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <ActivityIcon className="size-4" />
              Activity
              <span className="text-sm font-normal text-muted-foreground">
                {rows.length} of {events.length}
              </span>
            </CardTitle>
            <div className="flex items-center gap-2">
              <Input
                placeholder="Filter events…"
                value={globalFilter}
                onChange={(e) => setGlobalFilter(e.target.value)}
                className="h-8 w-56"
              />
              <NativeSelect
                size="sm"
                value={typeFilter}
                onChange={(e) =>
                  setTypeFilter(e.target.value as ActivityEventType | "all")
                }
              >
                <NativeSelectOption value="all">All events</NativeSelectOption>
                {EVENT_TYPES.map((t) => (
                  <NativeSelectOption key={t} value={t}>
                    {EVENT_META[t].label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                {table.getHeaderGroups().map((hg) => (
                  <TableRow key={hg.id}>
                    {hg.headers.map((header) => {
                      const canSort = header.column.getCanSort();
                      return (
                        <TableHead key={header.id}>
                          {canSort ? (
                            <SortHeader
                              label={String(header.column.columnDef.header)}
                              sorted={header.column.getIsSorted()}
                              onToggle={() => header.column.toggleSorting()}
                            />
                          ) : (
                            flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )
                          )}
                        </TableHead>
                      );
                    })}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={columns.length}
                      className="py-10 text-center text-sm text-muted-foreground"
                    >
                      {events.length === 0
                        ? "No activity recorded yet."
                        : "No events match the current filters."}
                    </TableCell>
                  </TableRow>
                ) : (
                  rows.map((row) => (
                    <TableRow key={row.id}>
                      {row.getVisibleCells().map((cell) => (
                        <TableCell key={cell.id}>
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          )}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
