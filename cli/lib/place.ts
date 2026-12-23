import fs from "node:fs";
import path from "node:path";
import { shown } from "./demos";
import { CliError } from "./errors";

/** The link(2) errors that mean only a copy can put the file there: another file system, one without hard links, or a file of another user's. */
const CANNOT_LINK = new Set(["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP"]);

/** Puts a disk image at to: as a hard link where possible, and otherwise as a copy, or as a link to previous when that is already an up-to-date copy. The file keeps its modification time, since web servers derive the ETag from it and visitors' saved changes are dropped when the ETag changes. */
export function placeImage(from: string, to: string, previous: string) {
  try {
    return fs.linkSync(from, to);
  } catch (err) {
    if (!CANNOT_LINK.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
  }
  if (sameFile(from, previous)) {
    try {
      return fs.linkSync(previous, to);
    } catch {
      // A file system without hard links needs a new copy each time.
    }
  }
  console.log(`Copying ${path.basename(from)} to ${shown(path.dirname(previous))}/, where it cannot be hard-linked.`);
  copySparse(from, to);
}

// Whole seconds, as in nginx's ETag, since file systems differ in how finely they keep times.
const mtime = (stat: fs.Stats) => Math.floor(stat.mtimeMs / 1000);

function sameFile(a: string, b: string) {
  const [x, y] = [fs.statSync(a), fs.statSync(b, { throwIfNoEntry: false })];
  return y !== undefined && x.size === y.size && mtime(x) === mtime(y);
}

/** Copies a file without writing its zeros, because disk.img is 4 GiB with a few hundred MiB of data. */
function copySparse(from: string, to: string) {
  const BLOCK = 64 * 1024;
  const buffer = Buffer.alloc(64 * BLOCK);
  const zeros = Buffer.alloc(BLOCK);
  const input = fs.openSync(from, "r");
  const output = fs.openSync(to, "wx");
  try {
    const { size, atime, mtime } = fs.fstatSync(input);
    for (let at = 0, read = 0; at < size; at += read) {
      read = fs.readSync(input, buffer, 0, buffer.length, at);
      if (!read) throw new CliError(`${shown(from)} got shorter while it was copied.`);
      for (let start = 0; start < read; start += BLOCK) {
        const block = buffer.subarray(start, Math.min(start + BLOCK, read));
        if (block.equals(zeros.subarray(0, block.length))) continue;
        for (let done = 0; done < block.length; ) done += fs.writeSync(output, block, done, block.length - done, at + start + done);
      }
    }
    fs.ftruncateSync(output, size);
    fs.futimesSync(output, atime, mtime);
  } finally {
    fs.closeSync(input);
    fs.closeSync(output);
  }
}
