import type { Pty } from "unkernel/node";

/** Connects this terminal to a pty in the guest until the program in it exits. */
export async function attach(pty: Pty) {
  const { stdin, stdout } = process;
  const resize = () => pty.resize(stdout.columns, stdout.rows);
  const type = (data: Buffer) => void pty.write(data);
  stdin.setRawMode?.(true);
  stdin.resume();
  stdin.on("data", type);
  process.on("SIGWINCH", resize);
  try {
    await pty.output.pipeTo(new WritableStream({ write: (b) => void stdout.write(b) })).catch(() => {});
    return await pty.ended;
  } finally {
    process.off("SIGWINCH", resize);
    stdin.off("data", type);
    stdin.setRawMode?.(false);
    stdin.pause();
  }
}
