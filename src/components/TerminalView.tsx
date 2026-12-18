import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "react";
import type { TerminalConfig } from "~/lib/config";
import type { Kernel } from "~/lib/machine";

type Pty = Awaited<ReturnType<Kernel["spawn"]>>;

/** Runs command in the guest (the login shell when it is empty) and shows it in an xterm; the process is killed on unmount. */
export function TerminalView({ vm, command = [], readOnly = false }: { vm: Kernel } & Omit<TerminalConfig, "title">) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    let disposed = false;
    let proc: Pty | undefined;
    const term = new Terminal({
      fontFamily: '"Geist Mono Variable", ui-monospace, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: !readOnly,
      disableStdin: readOnly,
      theme: { background: "#09090b", foreground: "#e4e4e7", cursor: "#e4e4e7", selectionBackground: "#3f3f46", scrollbarSliderBackground: "#27272a99" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    // A hidden tab has no size, and fitting it then would shrink the terminal to its minimum.
    const observer = new ResizeObserver(() => el.clientWidth && fit.fit());

    (async () => {
      // xterm measures the font when it opens, so the web font has to be loaded first.
      await document.fonts.load('13px "Geist Mono Variable"');
      if (disposed) return;
      term.open(el);
      if (el.clientWidth) fit.fit();
      observer.observe(el);
      const [program, ...args] = command;
      proc = await vm.spawn(program, args, { cols: term.cols, rows: term.rows });
      if (disposed) return proc.kill();
      proc.output.pipeTo(new WritableStream({ write: (b) => term.write(b) })).catch(() => {});
      if (!readOnly) term.onData((d) => proc!.write(d));
      term.onResize(({ cols, rows }) => proc!.resize(cols, rows));
    })();

    return () => {
      disposed = true;
      observer.disconnect();
      proc?.kill();
      term.dispose();
    };
  }, [vm]);

  return (
    <div className="term-panel h-full bg-terminal p-2">
      <div ref={host} className="h-full" />
    </div>
  );
}
