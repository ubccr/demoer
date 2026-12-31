import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { HEADER, MAGIC, PIECE, packName, pieceCount } from "../../src/lib/pack-format";
import { shown } from "./demos";
import { CliError } from "./errors";
import { writeFully } from "./files";
import { step } from "./progress";
import { mib, seconds } from "./text";

const gzip = promisify(zlib.gzip);
const BATCH = 32;

/** Writes the disk's pack beside it, unless it is already there, deletes the other packs there, and returns the pack's path. */
export async function packDisk(demo: string, disk: string) {
  const dir = path.dirname(disk);
  const input = fs.openSync(disk, "r");
  try {
    const { size, mtimeMs } = fs.fstatSync(input);
    const name = packName(mtimeMs);
    const pack = path.join(dir, name);
    if (!fs.existsSync(pack)) {
      const started = performance.now();
      const packing = step(`Compressing ${demo}'s disk`);
      const building = path.join(dir, "disk.pack.building");
      try {
        const written = await writePack(input, size, building);
        fs.renameSync(building, pack);
        packing.done(`Compressed ${demo}'s disk to ${mib(written)} MiB in ${seconds(started)}`);
      } catch (err) {
        packing.fail(`Could not compress ${shown(disk)}`);
        fs.rmSync(building, { force: true });
        throw err;
      }
    }
    for (const file of fs.readdirSync(dir)) if (/^disk\..+\.pack$/.test(file) && file !== name) fs.rmSync(path.join(dir, file));
    return pack;
  } finally {
    fs.closeSync(input);
  }
}

/** Returns the pack's size in bytes. */
async function writePack(input: number, size: number, file: string) {
  const count = pieceCount(size);
  const head = Buffer.alloc(HEADER + count * 4);
  head.writeUInt32LE(MAGIC, 0);
  head.writeUInt32LE(PIECE, 4);
  head.writeDoubleLE(size, 8);
  const zeros = Buffer.alloc(PIECE);
  const output = fs.openSync(file, "w");
  try {
    let at = head.length;
    for (let first = 0; first < count; first += BATCH) {
      const batch = Array.from({ length: Math.min(BATCH, count - first) }, (_, i) => {
        const start = (first + i) * PIECE;
        const piece = Buffer.allocUnsafe(Math.min(PIECE, size - start));
        readFully(input, piece, start);
        return piece.equals(zeros.subarray(0, piece.length)) ? undefined : gzip(piece);
      });
      for (const [i, data] of (await Promise.all(batch)).entries()) {
        if (!data) continue;
        head.writeUInt32LE(data.length, HEADER + (first + i) * 4);
        writeFully(output, data, at);
        at += data.length;
      }
    }
    writeFully(output, head, 0);
    return at;
  } finally {
    fs.closeSync(output);
  }
}

function readFully(fd: number, buffer: Buffer, at: number) {
  for (let done = 0; done < buffer.length; ) {
    const read = fs.readSync(fd, buffer, done, buffer.length - done, at + done);
    if (!read) throw new CliError("The disk image got shorter while it was compressed.");
    done += read;
  }
}
