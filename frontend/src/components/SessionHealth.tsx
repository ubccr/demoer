import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type {
  SessionContainerInfo,
  SessionContainersResponse,
  SessionHealth as Health,
} from "@/types";

/** Separate from the terminal's "Connected", which describes one WebSocket to one shell. Services with `demoer.exec: "false"` are shown only here. */

// Slow on purpose: each poll is a list-containers call, and container state rarely changes.
const POLL_MS = 5000;

const TONE: Record<Health, { dot: string; text: string; label: string }> = {
  healthy: {
    dot: "bg-green-500",
    text: "text-muted-foreground",
    label: "Healthy",
  },
  degraded: { dot: "bg-amber-500", text: "text-amber-500", label: "Degraded" },
  suspended: {
    dot: "bg-muted-foreground",
    text: "text-muted-foreground",
    label: "Suspended",
  },
  down: { dot: "bg-destructive", text: "text-destructive", label: "Down" },
  unknown: {
    dot: "bg-muted-foreground",
    text: "text-muted-foreground",
    label: "Unknown",
  },
};

function stateTone(state: string): string {
  if (state === "running") return "bg-green-500";
  if (state === "paused" || state === "restarting") return "bg-amber-500";
  return "bg-destructive";
}

export function SessionHealth({ sessionId }: { sessionId: string }) {
  const [data, setData] = useState<SessionContainersResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      apiFetch<SessionContainersResponse>(`/sessions/${sessionId}/containers`)
        .then((res) => {
          if (!cancelled) setData(res);
        })
        // A failed poll keeps the last known state: one dropped request is not evidence of a dropped container.
        .catch(() => {});
    void load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionId]);

  if (!data || data.containers.length === 0) return null;

  const tone = TONE[data.health] ?? TONE.unknown;
  const down = data.containers.filter((c) => c.state !== "running").length;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={`flex items-center gap-1.5 text-xs ${tone.text}`}
            aria-label={`Containers ${tone.label}${down > 0 ? `, ${down} not running` : ""}`}
          >
            <span className={`size-2 shrink-0 rounded-full ${tone.dot}`} />
            {tone.label}
          </span>
        }
      />
      <TooltipContent className="block max-w-sm">
        <ul className="space-y-1">
          {data.containers.map((c) => (
            <ContainerRow key={c.service} container={c} />
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

function ContainerRow({ container }: { container: SessionContainerInfo }) {
  return (
    <li className="flex items-baseline gap-2">
      <span
        className={`relative top-[-1px] size-2 shrink-0 rounded-full ${stateTone(container.state)}`}
      />
      <span className="font-medium">{container.service}</span>
      <span className="ml-auto opacity-70">
        {container.status || container.state}
      </span>
    </li>
  );
}
