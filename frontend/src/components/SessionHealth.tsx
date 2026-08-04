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

/**
 * The state of a session's containers, beside the terminal's connection state.
 *
 * These two answer different questions and used to be conflated. "Connected"
 * describes one WebSocket to one shell; a tutorial can have five services and
 * report "Connected" while four of them are dead, because only the service with
 * the open terminal is represented. A container that exits — the usual result of
 * a compose file that drops a capability its entrypoint needs — was visible
 * nowhere in the UI at all.
 *
 * Services with `demoer.exec: "false"` have no terminal by design, so this is
 * the only place they are ever shown.
 */

// Slow: containers change state on start, on crash, and on reset, and none of
// those are things a learner does twice a second. A session page open for an
// hour costs 720 requests, each one list-containers on a single project.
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

/** Docker's own vocabulary, which is what the status strings already use. */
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
        // A failed poll leaves the last known state on screen. Blanking the
        // indicator on one dropped request would read as "something is wrong"
        // when the containers are fine.
        .catch(() => {});
    void load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionId]);

  // Nothing to say until the first response lands.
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
      {/* Docker's summary already reads "Exited (1) 2 minutes ago", and the exit
          code in it is the most useful thing on this whole tooltip. */}
      <span className="ml-auto opacity-70">
        {container.status || container.state}
      </span>
    </li>
  );
}
