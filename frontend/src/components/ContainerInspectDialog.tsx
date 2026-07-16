import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { ContainerStatus } from "@/types";
import { Terminal } from "@/components/Terminal";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { RefreshCwIcon, TerminalIcon, ScrollTextIcon } from "lucide-react";

export type InspectTab = "logs" | "terminal";

interface ContainerInspectDialogProps {
  container: ContainerStatus;
  initialTab?: InspectTab;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Admin-only modal to inspect a single session container: tail its logs or open
// a raw exec shell. The terminal only mounts while its tab is active so xterm
// measures a real (non-zero) size.
export function ContainerInspectDialog({
  container,
  initialTab = "logs",
  open,
  onOpenChange,
}: ContainerInspectDialogProps) {
  const [tab, setTab] = useState<InspectTab>(initialTab);

  // Re-sync the active tab whenever the dialog is (re)opened for a container.
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab, container.id]);

  const label = container.service || container.name || container.id.slice(0, 12);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[80vh] max-h-[80vh] flex-col gap-3 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span>{label}</span>
            <span className="font-mono text-xs font-normal text-muted-foreground">
              {container.name}
            </span>
          </DialogTitle>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as InspectTab)}
          className="flex min-h-0 flex-1 flex-col gap-3"
        >
          <TabsList>
            <TabsTrigger value="logs" className="gap-1.5">
              <ScrollTextIcon className="size-3.5" />
              Logs
            </TabsTrigger>
            <TabsTrigger value="terminal" className="gap-1.5">
              <TerminalIcon className="size-3.5" />
              Terminal
            </TabsTrigger>
          </TabsList>

          <TabsContent value="logs" className="min-h-0 flex-1">
            {tab === "logs" && <LogsView containerId={container.id} />}
          </TabsContent>
          <TabsContent value="terminal" className="min-h-0 flex-1">
            {tab === "terminal" && (
              <div className="h-full overflow-hidden rounded-md border border-border bg-background p-2">
                <Terminal containerId={container.id} />
              </div>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function LogsView({ containerId }: { containerId: string }) {
  const [logs, setLogs] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ logs: string }>(
        `/containers/${containerId}/logs?tail=1000`,
      );
      setLogs(res.logs);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [containerId]);

  useEffect(() => {
    load();
  }, [load]);

  // Keep the newest lines in view after each (re)load.
  useEffect(() => {
    if (logs != null && preRef.current)
      preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [logs]);

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">Last 1000 lines</span>
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCwIcon className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
          Refresh
        </Button>
      </div>
      <pre
        ref={preRef}
        className="min-h-0 flex-1 overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap"
      >
        {error
          ? "Failed to load logs."
          : logs == null
            ? "Loading…"
            : logs.trim() === ""
              ? "No log output."
              : logs}
      </pre>
    </div>
  );
}
