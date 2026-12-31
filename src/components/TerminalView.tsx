import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "react";
import type { TerminalConfig } from "~/lib/config";
import { narrow } from "~/lib/layout";
import type { Kernel } from "~/lib/machine";
import { noteFocus, registerTerminal } from "~/lib/terminals";

type Pty = Awaited<ReturnType<Kernel["spawn"]>>;
type PtyEnd = Awaited<Pty["ended"]>;

function ended(end: PtyEnd, program: string) {
  if (end.type === "exit") return `${program} exited${end.code ? ` with code ${end.code}` : ""}`;
  if (end.type === "signal") return `${program} was killed by signal ${end.signal}`;
  return `${program} ended`;
}

const DARK: ITheme = { background: "#09090b", foreground: "#e4e4e7", cursor: "#e4e4e7", selectionBackground: "#3f3f46", scrollbarSliderBackground: "#27272a99" };

// xterm's own colors are made for a dark background, so the light theme names all sixteen. Its two whites are grays, as in other light terminals, so that text a program prints in white can be read.
const LIGHT: ITheme = {
  background: "#ffffff",
  foreground: "#27272a",
  cursor: "#27272a",
  selectionBackground: "#d4d4d8",
  scrollbarSliderBackground: "#d4d4d899",
  black: "#18181b",
  red: "#b91c1c",
  green: "#166534",
  yellow: "#a16207",
  blue: "#1d4ed8",
  magenta: "#86198f",
  cyan: "#155e75",
  white: "#52525b",
  brightBlack: "#71717a",
  brightRed: "#dc2626",
  brightGreen: "#15803d",
  brightYellow: "#b45309",
  brightBlue: "#2563eb",
  brightMagenta: "#a21caf",
  brightCyan: "#0e7490",
  brightWhite: "#a1a1aa",
};

// One array for every render, since the terminal starts its program again when command changes.
const LOGIN_SHELL: string[] = [];

/** Runs command in the guest (the login shell when it is empty) and shows it in an xterm, offering to start it again when it ends; the process is killed on unmount. */
export function TerminalView({ vm, index, command = LOGIN_SHELL, readOnly = false }: { vm: Kernel; index: number } & Omit<TerminalConfig, "title">) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let proc: Pty | undefined;
    let exited = false;
    let pending: string | undefined;
    let typed = "";
    const dark = matchMedia("(prefers-color-scheme: dark)");
    // On the light theme xterm changes a color that is hard to read against what is behind it, such as the white on red that ls gives a setuid program.
    const look = () => ({
      // At 13px a phone's width holds only about 43 columns, which wraps most tables that commands print; at 11px it holds about 51.
      fontSize: narrow.matches ? 11 : 13,
      ...(dark.matches ? { theme: DARK, minimumContrastRatio: 1 } : { theme: LIGHT, minimumContrastRatio: 4.5 }),
    });
    const restyle = () => {
      term.options = look();
      if (el.clientWidth) fit.fit();
    };
    const term = new Terminal({
      fontFamily: '"Geist Mono Variable", ui-monospace, monospace',
      lineHeight: 1.2,
      cursorBlink: !readOnly,
      disableStdin: readOnly,
      ...look(),
    });
    dark.addEventListener("change", restyle);
    narrow.addEventListener("change", restyle);
    const fit = new FitAddon();
    term.loadAddon(fit);
    // A hidden tab has no size, and fitting it then would shrink the terminal to its minimum.
    const observer = new ResizeObserver(() => el.clientWidth && fit.fit());

    const type = (text: string) => {
      // paste() wraps the text in bracketed-paste markers when the shell asked for them, so a multi-line command runs only on the Enter that follows.
      term.paste(text.replace(/\n+$/, ""));
      proc?.write("\r");
      term.focus();
    };
    const start = async () => {
      exited = false;
      const [program, ...args] = command;
      const next = await vm.spawn(program, args, { cols: term.cols, rows: term.rows });
      if (disposed) return void next.kill();
      proc = next;
      next.output.pipeTo(new WritableStream({ write: (b) => term.write(b) })).catch(() => {});
      if (typed) next.write(typed);
      typed = "";
      if (pending !== undefined) type(pending);
      pending = undefined;
      const end = await next.ended;
      if (disposed || proc !== next) return;
      exited = true;
      proc = undefined;
      const again = command.length ? "run it again" : "start a new shell";
      term.write(`\r\n\x1b[2m[${ended(end, program ?? "The shell")}. ${readOnly ? "Click here" : "Press Enter"} to ${again}.]\x1b[0m\r\n`);
    };
    const restart = () => {
      if (!exited || disposed) return;
      exited = false;
      start();
    };

    // Keys typed while the program starts go to it once it runs.
    term.onData((data) => {
      if (exited) return void (data === "\r" && restart());
      if (proc) proc.write(data);
      else typed += data;
    });
    term.onResize(({ cols, rows }) => proc?.resize(cols, rows));
    if (readOnly) el.addEventListener("click", restart);
    el.addEventListener("focusin", () => noteFocus(index));
    const unregister = registerTerminal(index, {
      run(text) {
        if (proc) return type(text);
        pending = text;
        restart();
      },
    });

    (async () => {
      // xterm measures the font when it opens, so the web font has to be loaded first.
      await document.fonts.load('13px "Geist Mono Variable"');
      if (disposed) return;
      term.open(el);
      if (el.clientWidth) fit.fit();
      observer.observe(el);
      await start();
    })();

    return () => {
      disposed = true;
      unregister();
      dark.removeEventListener("change", restyle);
      narrow.removeEventListener("change", restyle);
      observer.disconnect();
      proc?.kill();
      term.dispose();
    };
  }, [vm, index, command, readOnly]);

  return (
    <div className="term-panel h-full bg-terminal p-2">
      <div ref={host} className="h-full" />
    </div>
  );
}
