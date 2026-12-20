import type { Pty } from "unkernel/node";

const CTRL_RIGHT_BRACKET = 0x1d;
const ALTERNATE_ON = ["\x1b[?1049h", "\x1b[?1047h", "\x1b[?47h"];
const ALTERNATE_OFF = ["\x1b[?1049l", "\x1b[?1047l", "\x1b[?47l"];

/** Whether the terminal is on the alternate screen after output, as full-screen programs such as vim and top switch to it and back. */
function onAlternateScreen(output: Uint8Array, before: boolean) {
  const text = Buffer.from(output.buffer, output.byteOffset, output.byteLength).toString("latin1");
  const last = (marks: string[]) => Math.max(...marks.map((mark) => text.lastIndexOf(mark)));
  const on = last(ALTERNATE_ON);
  const off = last(ALTERNATE_OFF);
  return on === off ? before : on > off;
}

/** Connects this terminal to a pty in the guest until the program in it exits; onEscape, when given, runs on Ctrl-] instead of sending it. */
export async function attach(pty: Pty, { onEscape }: { onEscape?: () => void } = {}) {
  const { stdin, stdout } = process;
  let alternate = false;
  const resize = () => pty.resize(stdout.columns, stdout.rows);
  const type = (data: Buffer) => {
    if (!onEscape || !data.includes(CTRL_RIGHT_BRACKET)) return void pty.write(data);
    // The program is cut off, so it never turns off the modes it turned on. Leaving an alternate screen that was never entered would move the cursor to a saved position instead.
    stdout.write(`${alternate ? "\x1b[?1049l" : ""}\x1b[?2004l\x1b[?25h\x1b[0m\r\n`);
    onEscape();
  };
  stdin.setRawMode?.(true);
  stdin.resume();
  stdin.on("data", type);
  process.on("SIGWINCH", resize);
  try {
    const output = new WritableStream<Uint8Array>({
      write(bytes) {
        alternate = onAlternateScreen(bytes, alternate);
        stdout.write(bytes);
      },
    });
    await pty.output.pipeTo(output).catch(() => {});
    return await pty.ended;
  } finally {
    process.off("SIGWINCH", resize);
    stdin.off("data", type);
    stdin.setRawMode?.(false);
    stdin.pause();
  }
}
