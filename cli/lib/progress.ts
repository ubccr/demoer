import { log, progress, S_BAR, S_STEP_CANCEL, S_STEP_ERROR, S_STEP_SUBMIT, spinner, unicode } from "@clack/prompts";
import { styleText } from "node:util";

// clack draws with cursor movements even into a pipe, which leaves escape codes in CI logs, so off a terminal these print plain lines.
const live = process.stdout.isTTY === true && process.env.CI !== "true";

// clack catches Ctrl-C to draw its cancel message, which would otherwise leave the command running.
const onCancel = () => process.exit(130);

export interface Step {
  message(text: string): void;
  done(text: string): void;
  fail(text: string): void;
}

/** A spinner with the time since it started, which done and fail leave on screen as a finished line. */
export function step(text: string): Step {
  if (!live) {
    console.log(text);
    return { message() {}, done: (t) => console.log(t), fail: (t) => console.error(t) };
  }
  const s = spinner({ indicator: "timer", onCancel });
  s.start(fit(text));
  return { message: (t) => s.message(fit(t)), done: (t) => s.stop(fit(t)), fail: (t) => s.error(t) };
}

interface LogStep extends Step {
  /** Adds a line to the window of output under the spinner. */
  line(text: string): void;
}

const FRAMES = unicode ? ["◒", "◐", "◓", "◑"] : ["•", "o", "O", "0"];
const timer = (since: number) => {
  const s = Math.floor((performance.now() - since) / 1000);
  return s >= 60 ? `[${Math.floor(s / 60)}m ${s % 60}s]` : `[${s}s]`;
};

/** Cuts text to a number of terminal columns, after taking out control characters, so each line drawn takes exactly one row. */
function clip(text: string, columns: number) {
  const clean = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\t/g, "  ").replace(/[\x00-\x1f\x7f]/g, "");
  if (Bun.stringWidth(clean) <= columns) return clean;
  let out = "";
  for (const char of clean) {
    if (Bun.stringWidth(`${out}${char}…`) > columns) break;
    out += char;
  }
  return `${out}…`;
}

/** Text cut to the terminal's width, less room columns for what is drawn beside it. */
const fit = (text: string, room = 12) => clip(text, (process.stdout.columns || 80) - room);

/** A spinner like step's, with the last few lines of output in a window under it, which collapses when the step ends; for a terminal only. */
function logStep(title: string, limit = 5): LogStep {
  const out = process.stdout;
  const bar = styleText("gray", S_BAR);
  const started = performance.now();
  const tail: string[] = [];
  let text = title;
  let frame = 0;
  let drawn = 0;

  const erase = () => {
    if (drawn) out.write(`\x1b[${drawn}F\x1b[J`);
    drawn = 0;
  };
  const draw = () => {
    const columns = out.columns || 80;
    erase();
    const lines = [`${styleText("magenta", FRAMES[frame++ % FRAMES.length])}  ${clip(`${text} ${timer(started)}`, columns - 3)}`, ...tail.map((l) => `${bar}  ${styleText("dim", clip(l, columns - 3))}`)];
    out.write(`${lines.join("\n")}\n`);
    drawn = lines.length;
  };
  const end = (symbol: string, final: string) => {
    clearInterval(interval);
    process.off("SIGINT", cancel);
    process.off("exit", showCursor);
    erase();
    out.write(`${symbol}  ${clip(`${final} ${timer(started)}`, (out.columns || 80) - 3)}\n\x1b[?25h`);
  };
  // The cursor is hidden while the window redraws, and would stay hidden if the command ended in the middle of a step.
  const showCursor = () => out.write("\x1b[?25h");
  const cancel = () => {
    end(styleText("red", S_STEP_CANCEL), "Canceled");
    process.exit(130);
  };

  out.write(`${bar}\n\x1b[?25l`);
  process.on("SIGINT", cancel);
  process.on("exit", showCursor);
  draw();
  const interval = setInterval(draw, 80);
  return {
    message: (t) => void (text = t),
    line(t) {
      if (!t.trim()) return;
      tail.push(t);
      if (tail.length > limit) tail.shift();
    },
    done: (t) => end(styleText("green", S_STEP_SUBMIT), t),
    fail: (t) => end(styleText("red", S_STEP_ERROR), t),
  };
}

/** Shows a program's output as steps, each begun by a line starting with "==> ": on a terminal a spinner per step with its last lines under it, and the whole output again if it fails; elsewhere every line, with the elapsed time before each step. */
export function outputSteps(first: string) {
  const started = performance.now();
  const decoder = new TextDecoder();
  const lines: string[] = [];
  let partial = "";
  let name = first;
  let current = live ? logStep(first) : undefined;
  if (!current) console.log(first);

  const line = (text: string) => {
    lines.push(text);
    const marker = text.startsWith("==> ") ? text.slice(4) : undefined;
    if (!current) console.log(marker ? `[${((performance.now() - started) / 1000).toFixed(1)}s] ${text}` : text);
    else if (marker === undefined) current.line(text);
    // The first spinner, which stood for the time before the program named a step, becomes that step.
    else if (lines.length === 1) current.message(marker);
    else {
      current.done(name);
      current = logStep(marker);
    }
    if (marker) name = marker;
  };
  const flush = () => {
    if (partial) line(partial);
    partial = "";
  };

  return {
    write(bytes: Uint8Array) {
      const pieces = (partial + decoder.decode(bytes, { stream: true })).split("\n");
      partial = pieces.pop() ?? "";
      for (const piece of pieces) line(piece.replace(/\r$/, ""));
    },
    /** Ends the last step; summary is the line printed in its place when the output was not on a terminal. */
    done(summary: string) {
      flush();
      if (current) current.done(name);
      else console.log(summary);
    },
    fail() {
      flush();
      if (!current) return console.error(`${name} failed`);
      current.fail(`${name} failed`);
      showOutput(lines);
    },
  };
}

/** The line that ends a command's steps. */
export function finish(text: string) {
  if (live) log.success(text);
  else console.log(text);
}

/** A progress bar over a number of bytes, shown in MiB. */
export function bytes(text: string, total: number) {
  const mib = (n: number) => Math.round(n / 2 ** 20);
  if (!live) {
    console.log(`${text} (${mib(total)} MiB)`);
    return { update() {}, done: (t: string) => console.log(t), fail: (t: string) => console.error(t) };
  }
  const bar = progress({ max: mib(total), style: "heavy", onCancel });
  // The bar itself takes about 45 columns.
  bar.start(fit(text, 50));
  let shown = 0;
  return {
    update(loaded: number) {
      const now = Math.min(mib(loaded), mib(total));
      if (now > shown) bar.advance(now - shown, fit(`${text}: ${now} of ${mib(total)} MiB`, 50));
      shown = Math.max(shown, now);
    },
    done: (t: string) => bar.stop(fit(t)),
    fail: (t: string) => bar.error(t),
  };
}

/** Prints lines a command wrote, as a block under the step they belong to. */
export function showOutput(lines: string[]) {
  if (!lines.length) return;
  if (live) log.message(lines.join("\n"), { spacing: 0 });
  else for (const line of lines) console.log(line);
}
