import { errorMessage } from "../lib/error-message";
import { HEADER, MAGIC, PIECE, packName, pieceCount } from "../lib/pack-format";

interface Disk {
  url: string;
  size: number;
  /** disk.img's ETag and Last-Modified. */
  version: Record<string, string>;
  pack: string;
  /** Where each piece starts in the pack, and where the last one ends. */
  at: Float64Array;
}

const disks = new Map<string, Promise<Disk | null>>();

/** Answers the machine's reads of disk.img from the pack beside it, or from disk.img itself when there is no usable pack. */
export async function packedDisk(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.get("range") ?? "");
  if (!range) return fetch(req);
  // Only the request with which the machine opens the disk has no query. It goes to disk.img, whose ETag the machine then expects of every reply.
  if (!url.search) {
    const res = await fetch(req);
    disks.set(url.pathname, describe(url.pathname, res));
    return res;
  }

  const disk = await opened(url.pathname);
  const start = Number(range[1]);
  if (!disk || start >= disk.size) return fetch(req);
  const end = Math.min(Number(range[2]) + 1, disk.size);
  const abort = new AbortController();
  const chunks = read(disk, url.search, start, end, { cache: req.cache, signal: abort.signal });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await chunks.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: () => abort.abort(),
  });
  const headers = { ...disk.version, "content-type": "application/octet-stream", "content-range": `bytes ${start}-${end - 1}/${disk.size}`, "content-length": String(end - start) };
  return new Response(body, { status: 206, headers });
}

/** The disk as the machine opened it, or as it is on the server when the browser has restarted this worker since. */
function opened(path: string) {
  let disk = disks.get(path);
  if (!disk) {
    disk = fetch(path, { headers: { range: "bytes=0-0" }, cache: "no-store" }).then(
      (res) => describe(path, res),
      () => null,
    );
    disks.set(path, disk);
  }
  return disk;
}

/** The disk a reply to a range request for disk.img tells of, or null when its pack cannot be used and it is read from disk.img itself. */
async function describe(url: string, res: Response): Promise<Disk | null> {
  const size = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1]);
  if (res.status !== 206 || !size) return null;
  try {
    const modified = res.headers.get("last-modified");
    const mtime = Date.parse(modified ?? "");
    if (!modified || Number.isNaN(mtime)) throw new Error(`${url} has no Last-Modified header, which names the pack`);
    const etag = res.headers.get("etag");
    const pack = url.replace(/[^/]*$/, packName(mtime));
    return { url, size, version: { "last-modified": modified, ...(etag && { etag }) }, pack, at: await readIndex(pack, size) };
  } catch (err) {
    console.info(`Reading ${url} uncompressed, since its pack cannot be used: ${errorMessage(err)}`);
    return null;
  }
}

async function readIndex(url: string, size: number) {
  const count = pieceCount(size);
  const length = HEADER + count * 4;
  const head = new DataView(await (await fetchRange(url, 0, length)).arrayBuffer());
  if (head.byteLength !== length || head.getUint32(0, true) !== MAGIC || head.getUint32(4, true) !== PIECE || head.getFloat64(8, true) !== size) throw new Error(`${url} is not a pack of this disk`);
  const at = new Float64Array(count + 1);
  at[0] = length;
  for (let n = 0; n < count; n++) at[n + 1] = at[n] + head.getUint32(HEADER + n * 4, true);
  return at;
}

async function fetchRange(url: string, start: number, end: number, init?: RequestInit) {
  const res = await fetch(url, { ...init, headers: { range: `bytes=${start}-${end - 1}` } });
  if (res.status === 206 && res.headers.get("content-range")?.startsWith(`bytes ${start}-${end - 1}/`)) return res;
  res.body?.cancel().catch(() => {});
  throw new Error(`${url}: no bytes ${start}-${end - 1} (HTTP ${res.status})`);
}

/** Reads the disk's bytes from the pack and, if that fails partway, the rest of them from disk.img. */
async function* read(disk: Disk, query: string, start: number, end: number, init: RequestInit) {
  let at = start;
  try {
    for await (const chunk of unpack(disk, query, start, end, init)) {
      at += chunk.length;
      yield chunk;
    }
  } catch {
    // The pack's download can still fail after its last piece, in the read that only completes the cache entry, and then nothing is left to fetch.
    if (at === end) return;
    const res = await fetchRange(disk.url + query, at, end, init);
    // A site deployed since the machine opened the disk has another disk.img, whose bytes must not be mixed with this one's.
    for (const [name, value] of Object.entries(disk.version)) if (res.headers.get(name) !== value) throw new Error(`${disk.url} changed since it was opened`);
    if (!res.body) throw new Error(`${disk.url}: no response body`);
    const reader = res.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      at += part.value.length;
      yield part.value;
    }
    if (at !== end) throw new Error(`${disk.url} ended early`);
  }
}

async function* unpack(disk: Disk, query: string, start: number, end: number, init: RequestInit) {
  const { pack, at } = disk;
  const first = Math.floor(start / PIECE);
  const last = Math.floor((end - 1) / PIECE);
  // The machine's ?kwb= query goes on to the pack, since it gives each block of the disk an entry of its own in the browser's cache. unkernel lets one request at a time use an entry, which must hold for the pack's entries too.
  const body = at[last + 1] > at[first] ? (await fetchRange(pack + query, at[first], at[last + 1], init)).body?.getReader() : undefined;
  let buffered = new Uint8Array(0);
  const take = async (length: number) => {
    const out = new Uint8Array(length);
    for (let filled = 0; filled < length; ) {
      if (!buffered.length) {
        const part = await body?.read();
        if (!part?.value) throw new Error(`${pack} ended early`);
        buffered = part.value;
      }
      const part = buffered.subarray(0, length - filled);
      out.set(part, filled);
      buffered = buffered.subarray(part.length);
      filled += part.length;
    }
    return out;
  };
  for (let n = first; n <= last; n++) {
    const from = n * PIECE;
    const size = Math.min(PIECE, disk.size - from);
    const packed = at[n + 1] - at[n];
    const piece = packed ? await gunzip(await take(packed)) : new Uint8Array(size);
    if (piece.length !== size) throw new Error(`${pack}: piece ${n} has ${piece.length} bytes instead of ${size}`);
    yield piece.subarray(Math.max(0, start - from), Math.min(size, end - from));
  }
  // Reading to the end lets the browser finish its cache entry before the machine asks for more.
  await body?.read();
}

const gunzip = async (data: Uint8Array<ArrayBuffer>) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
