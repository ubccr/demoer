import fs from "node:fs";

const CHUNK = 1 << 20;
const ZERO = Buffer.alloc(CHUNK);

/** Copies a file writing only its non-zero chunks, so a 4 GiB disk image keeps its holes and takes only the space of its data. */
export async function copySparse(from: string, to: string, onProgress?: (fraction: number) => void) {
  const src = fs.openSync(from, "r");
  const dst = fs.openSync(to, "w");
  const buf = Buffer.alloc(CHUNK);
  const { size, atime, mtime } = fs.fstatSync(src);
  for (let pos = 0; pos < size; pos += CHUNK) {
    const n = fs.readSync(src, buf, 0, CHUNK, pos);
    if (!buf.subarray(0, n).equals(ZERO.subarray(0, n))) fs.writeSync(dst, buf, 0, n, pos);
    // Every 64 MiB, so a spinner can draw and the progress shows.
    if ((pos / CHUNK) % 64 === 63) {
      onProgress?.(pos / size);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  fs.ftruncateSync(dst, size);
  fs.closeSync(src);
  fs.closeSync(dst);
  // nginx derives the ETag from the modification time, and visitors' saved changes are dropped when an image's ETag changes, so a rebuild must not give an unchanged image a new one.
  fs.utimesSync(to, atime, mtime);
}
