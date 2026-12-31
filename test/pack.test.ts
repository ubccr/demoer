import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { packDisk } from "../cli/lib/pack";
import { serveDir } from "../cli/lib/server";
import { HEADER, PIECE, packName } from "../src/lib/pack-format";

const DISK = "/_demoer/images/alpha/disk.img";
// Pieces 0, 2 and 6 hold data, 3 is random and so does not compress, the last is short, and the others are zeros.
const SIZE = 6 * PIECE + 1000;
const BUILT = 1_700_000_000;

let root: string;
let disk: string;
let bytes: Buffer;
let server: ReturnType<typeof serveDir>;
let requests: string[];
/** Changes the server's reply to a request. */
let intercept: (url: URL, res: Response) => Response | Promise<Response>;
/** A service worker as the browser starts it, with nothing remembered. */
let packedDisk: typeof import("../src/sw/packed").packedDisk;
let workers = 0;
const startWorker = async () => {
  ({ packedDisk } = await import(`../src/sw/packed?${workers++}`));
};

function writeDisk(fill: number, built: number) {
  bytes = Buffer.alloc(SIZE);
  bytes.fill(`disk ${fill} `, 100, PIECE - 100);
  bytes.fill(`more ${fill} `, 2 * PIECE, 3 * PIECE);
  crypto.getRandomValues(new Uint8Array(bytes.buffer, bytes.byteOffset + 3 * PIECE, 65536));
  bytes.fill(`last ${fill} `, 6 * PIECE);
  fs.writeFileSync(disk, bytes);
  fs.utimesSync(disk, built, built);
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "demoer-pack-"));
  disk = path.join(root, DISK);
  fs.mkdirSync(path.dirname(disk), { recursive: true });
  writeDisk(1, BUILT);
  server = serveDir(root, { port: 0, hostname: "localhost" });
  requests = [];
  intercept = (_, res) => res;
  const realFetch = globalThis.fetch;
  spyOn(console, "log").mockImplementation(() => {});
  spyOn(console, "info").mockImplementation(() => {});
  spyOn(globalThis, "fetch").mockImplementation((async (input: string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.url, server.url);
    const headers = new Headers(init?.headers ?? (input as Request).headers);
    requests.push(`${path.basename(url.pathname)} ${headers.get("range")}`);
    return intercept(url, await realFetch(url, { headers, signal: init?.signal }));
  }) as typeof fetch);
  await startWorker();
});
afterEach(async () => {
  mock.restore();
  await server.stop(true);
  fs.rmSync(root, { recursive: true, force: true });
});

const ask = (start: number, end: number, query = "?kwb=0") => packedDisk(new Request(new URL(DISK + query, server.url), { headers: { range: `bytes=${start}-${end - 1}` } }));

async function open() {
  const res = await ask(0, PIECE, "");
  await res.arrayBuffer();
  return res.headers.get("etag");
}

async function expectRead(start: number, end: number) {
  const res = await ask(start, end);
  expect([res.status, res.headers.get("content-range")]).toEqual([206, `bytes ${start}-${Math.min(end, SIZE) - 1}/${SIZE}`]);
  expect(Buffer.from(await res.arrayBuffer()).equals(bytes.subarray(start, end))).toBe(true);
  return res;
}

const isPack = (url: URL) => url.pathname.endsWith(".pack");
const diskRequests = () => requests.filter((r) => r.startsWith("disk.img"));

describe("packDisk", () => {
  test("keeps the pack while the disk is unchanged and replaces it after a rebuild", async () => {
    const pack = await packDisk("alpha", disk);
    expect(path.basename(pack)).toBe(packName(BUILT * 1000));
    expect(fs.statSync(pack).size).toBeLessThan(PIECE);
    const { ino } = fs.statSync(pack);
    expect(await packDisk("alpha", disk)).toBe(pack);
    expect(fs.statSync(pack).ino).toBe(ino);

    writeDisk(2, BUILT + 60);
    for (const left of ["disk.pack.building", `disk.${BUILT}.pack`]) fs.writeFileSync(path.join(path.dirname(disk), left), "left by an interrupted build or an earlier format");
    await packDisk("alpha", disk);
    expect(fs.readdirSync(path.dirname(disk)).sort()).toEqual([packName((BUILT + 60) * 1000), "disk.img"]);
  });
});

describe("the service worker", () => {
  test("reads exactly the disk's bytes from the pack, under disk.img's ETag", async () => {
    await packDisk("alpha", disk);
    const etag = await open();
    requests = [];
    for (const [start, end] of [
      [0, SIZE],
      [PIECE, 2 * PIECE],
      [4 * PIECE, 6 * PIECE],
      [PIECE - 10, 2 * PIECE + 10],
      [2 * PIECE + 5, 2 * PIECE + 6],
      [6 * PIECE, 7 * PIECE],
    ]) {
      expect((await expectRead(start, end)).headers.get("etag")).toBe(etag);
    }
    expect(diskRequests()).toEqual([]);
  });

  test("goes on with the pack after the browser restarts it", async () => {
    await packDisk("alpha", disk);
    const etag = await open();
    await startWorker();
    requests = [];
    expect((await expectRead(0, SIZE)).headers.get("etag")).toBe(etag);
    expect(diskRequests()).toEqual(["disk.img bytes=0-0"]);
  });

  test("reads disk.img when there is no pack, or not one of this disk, and says so", async () => {
    await open();
    await expectRead(0, SIZE);
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining(`${DISK} uncompressed`));
    const pack = path.join(path.dirname(disk), packName(BUILT * 1000));
    for (const content of ["", "<!doctype html>", Buffer.alloc(HEADER + 7 * 4)]) {
      fs.writeFileSync(pack, content);
      await startWorker();
      await open();
      await expectRead(0, SIZE);
    }

    await packDisk("alpha", disk);
    intercept = (_, res) => {
      const headers = new Headers(res.headers);
      headers.delete("last-modified");
      return new Response(res.body, { status: res.status, headers });
    };
    await startWorker();
    await open();
    requests = [];
    await expectRead(0, SIZE);
    expect(requests).toEqual([`disk.img bytes=0-${SIZE - 1}`]);
    expect(console.info).toHaveBeenLastCalledWith(expect.stringContaining("no Last-Modified header"));
  });

  test("reads the rest from disk.img when the pack's download stops partway or its data is damaged", async () => {
    const pack = await packDisk("alpha", disk);
    await open();
    await expectRead(0, PIECE);
    let cut = 0;
    intercept = async (url, res) => {
      if (!isPack(url)) return res;
      const data = new Uint8Array(await res.arrayBuffer());
      const half = data.subarray(0, data.length / 2);
      cut++;
      const body = new ReadableStream({
        start: (c) => c.enqueue(half),
        pull: (c) => c.error(new Error("connection lost")),
      });
      return new Response(body, { status: 206, headers: res.headers });
    };
    requests = [];
    await expectRead(0, SIZE);
    expect(cut).toBe(1);
    expect(diskRequests()).toHaveLength(1);
    expect(diskRequests()[0]).not.toContain("bytes=0-");

    intercept = (_, res) => res;
    const damaged = fs.readFileSync(pack);
    damaged.fill(0xff, damaged.length - 20);
    fs.writeFileSync(pack, damaged);
    requests = [];
    await expectRead(0, SIZE);
    expect(diskRequests()).toEqual([`disk.img bytes=${6 * PIECE}-${SIZE - 1}`]);
  });

  test("never gives an open machine another build's bytes", async () => {
    const old = await packDisk("alpha", disk);
    const etag = await open();
    await expectRead(0, PIECE);
    writeDisk(2, BUILT + 60);
    await packDisk("alpha", disk);
    expect(fs.existsSync(old)).toBe(false);

    expect(
      await ask(0, SIZE)
        .then((res) => res.arrayBuffer())
        .catch(() => "failed"),
    ).toBe("failed");

    // The machine rejects a reply whose ETag is not the one it opened the disk with.
    await startWorker();
    expect((await expectRead(0, SIZE)).headers.get("etag")).not.toBe(etag);
  });
});
