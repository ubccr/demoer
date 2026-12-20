import { ExternalLinkIcon, PlugZapIcon, RotateCwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { MachineFailed, Notice, Unsupported } from "~/components/Notice";
import { Button } from "~/components/ui/button";
import { type AppConfig, config } from "~/lib/config";
import { useMachine } from "~/lib/machine";
import { resetServiceWorker } from "~/lib/proxy";

export function Preview({ app }: { app: AppConfig }) {
  const { app: state, appWait, phase, status, unsupported } = useMachine();
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState(app.path);
  const [draft, setDraft] = useState(app.path);

  const currentPath = () => {
    const location = frame.current?.contentWindow?.location;
    return location ? location.pathname + location.search + location.hash : draft;
  };
  const go = (path: string) => {
    const next = path.startsWith("/") ? path : `/${path}`;
    setDraft(next);
    if (next === src) frame.current?.contentWindow?.location.replace(next);
    else setSrc(next);
  };

  if (unsupported) return <Unsupported problems={unsupported} />;
  if (phase === "fault") return <MachineFailed status={status} />;
  if (state === "unreachable") {
    return (
      <Notice title={`${app.title} can't be shown here`}>
        <p>
          The page reaches {app.title} through a service worker, and browsers only allow those on <code>localhost</code> or over HTTPS. Open the demo from one
          of those.
        </p>
      </Notice>
    );
  }
  if (state === "waiting") return <Waiting app={app} wait={appWait} />;

  return (
    <div className="flex h-full flex-col">
      <form
        className="flex items-center gap-1 border-b px-2 py-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          go(draft);
        }}
      >
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Reload" title="Reload" onClick={() => frame.current?.contentWindow?.location.reload()}>
          <RotateCwIcon />
        </Button>
        <label className="flex h-7 min-w-0 flex-1 items-center rounded-md border bg-muted/40 font-mono text-xs transition-[box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
          <span className="ps-2.5 text-muted-foreground select-none" title={`Port ${app.port} inside the machine`}>
            :{app.port}
          </span>
          <input
            aria-label="Path"
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent pe-2.5 outline-none"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
        <Button type="button" variant="ghost" size="sm" onClick={() => window.open(currentPath(), "_blank")}>
          <ExternalLinkIcon />
          Open in new tab
        </Button>
        <ReconnectButton iconOnly />
      </form>
      <iframe ref={frame} title={app.title} src={src} className="min-h-0 flex-1 bg-white" onLoad={() => setDraft(currentPath())} />
    </div>
  );
}

const RECONNECT_HINT = "Re-registers the service worker that carries the app's requests, then reloads the page. The machine restarts but keeps its files.";

function ReconnectButton({ iconOnly = false }: { iconOnly?: boolean }) {
  return (
    <Button
      type="button"
      variant={iconOnly ? "ghost" : "outline"}
      size={iconOnly ? "icon-sm" : "sm"}
      aria-label="Reconnect"
      title={RECONNECT_HINT}
      onClick={resetServiceWorker}
    >
      <PlugZapIcon />
      {!iconOnly && "Reconnect"}
    </Button>
  );
}

const SLOW_MS = 20_000;

function Waiting({ app, wait }: { app: AppConfig; wait?: { waited: number; error: string } }) {
  const seconds = wait ? Math.round(wait.waited / 1000) : 0;
  const shell = config.terminals.find((t) => !t.readOnly)?.title;
  return (
    <Notice title={`Waiting for ${app.title}${seconds ? ` · ${seconds} s` : ""}`} action={<ReconnectButton />}>
      <p>It appears here once it answers on port {app.port} inside the machine.</p>
      {wait && wait.waited > SLOW_MS && (
        <p>
          Nothing has answered yet ({wait.error}). {shell ? `Check in the ${shell} tab that it is running.` : "Check that it is running."}
        </p>
      )}
    </Notice>
  );
}
