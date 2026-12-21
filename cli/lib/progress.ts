import { log, progress, spinner, taskLog } from "@clack/prompts";
import { mib } from "./text";

// clack draws with cursor movements even into a pipe, which leaves escape codes in CI logs, so off a terminal these print plain lines.
const live = process.stdout.isTTY === true && process.env.CI !== "true";

// clack catches Ctrl-C to draw its cancel message, which would otherwise leave the command running.
const onCancel = () => process.exit(130);

/** Text without what changes how many rows it takes on screen other than its new lines: escape codes, tabs and control characters. */
const plain = (text: string) =>
  Bun.stripANSI(text)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "");

/** Text cut to one row of the terminal, less room columns for what is drawn beside it. */
function fit(text: string, room = 12) {
  const columns = (process.stdout.columns || 80) - room;
  const line = plain(text).replaceAll("\n", " ");
  // One column short, since sliceAnsi keeps a wide character that starts in the last column it is given.
  return Bun.stringWidth(line) <= columns ? line : Bun.sliceAnsi(line, 0, columns - 1, "…");
}

export interface Step {
  done(text: string): void;
  fail(text: string): void;
}

/** A spinner with the time since it started, which done and fail leave on screen as a finished line. */
export function step(text: string): Step {
  if (!live) {
    console.log(text);
    return { done: (t) => console.log(t), fail: (t) => console.error(t) };
  }
  const s = spinner({ indicator: "timer", onCancel });
  s.start(fit(text));
  return { done: (t) => s.stop(fit(t)), fail: (t) => s.error(t) };
}

/** A step that shows a program's output: on a terminal its last few lines under the title, replaced by one line when it ends well and by the whole output when it fails; elsewhere every line as it comes. */
export function outputLog(title: string): Step & { write(bytes: Uint8Array): void } {
  if (!live) {
    console.log(title);
    return { write: (bytes) => void process.stdout.write(bytes), done: (t) => console.log(t), fail: (t) => console.error(t) };
  }
  const decoder = new TextDecoder();
  const task = taskLog({ title, limit: 5, retainLog: true });
  let newline = "";
  return {
    write(bytes) {
      // taskLog works out how many rows to redraw from the length of each line, which escape codes and control characters would throw off.
      const text = newline + plain(decoder.decode(bytes, { stream: true }));
      // A closing new line waits for the output after it, or the last of the lines shown would always be an empty one.
      newline = text.endsWith("\n") ? "\n" : "";
      task.message(text.slice(0, text.length - newline.length), { raw: true });
    },
    done: (t) => task.success(t),
    fail: (t) => task.error(t),
  };
}

/** The line that ends a command's steps. */
export function finish(text: string) {
  if (live) log.success(text);
  else console.log(text);
}

/** A progress bar over a number of bytes, shown in MiB. */
export function bytes(text: string, total: number) {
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
