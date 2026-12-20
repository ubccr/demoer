import { concat } from "./bytes";

const encoder = new TextEncoder();
const LIMIT = 16 * 1024;
/** Bytes that can follow a tag's name: whitespace, "/" and ">". */
const NAME_END = new Set([9, 10, 12, 13, 32, 47, 62]);
const lower = (byte: number) => (byte >= 65 && byte <= 90 ? byte + 32 : byte);

/** Where a tag such as "<head" ends, just past its ">", in any case but not as part of a longer name such as "<header"; -1 when it is absent or not complete yet. */
export function afterTag(bytes: Uint8Array, tag: string) {
  const name = encoder.encode(tag.toLowerCase());
  for (let i = 0; i + name.length < bytes.length; i++) {
    let j = 0;
    while (j < name.length && lower(bytes[i + j]) === name[j]) j++;
    if (j < name.length || !NAME_END.has(bytes[i + j])) continue;
    const close = bytes.indexOf(62, i + j);
    return close < 0 ? -1 : close + 1;
  }
  return -1;
}

/** Inserts html into a streamed HTML document right after <head>, or after the doctype when the first 16 KiB have no <head>, passing the rest through as it arrives. */
export function injectAfterHead(html: string): TransformStream<Uint8Array, Uint8Array> {
  const snippet = encoder.encode(html);
  let pending: Uint8Array | null = new Uint8Array(0);
  const insert = (bytes: Uint8Array, at: number) => concat(concat(bytes.subarray(0, at), snippet), bytes.subarray(at));
  const fallback = (bytes: Uint8Array) => Math.max(afterTag(bytes, "<!doctype"), 0);
  return new TransformStream({
    transform(chunk, controller) {
      if (!pending) return controller.enqueue(chunk);
      pending = concat(pending, chunk);
      const at = afterTag(pending, "<head");
      if (at < 0 && pending.length < LIMIT) return;
      controller.enqueue(insert(pending, at < 0 ? fallback(pending) : at));
      pending = null;
    },
    flush(controller) {
      if (!pending) return;
      const at = afterTag(pending, "<head");
      controller.enqueue(insert(pending, at < 0 ? fallback(pending) : at));
    },
  });
}
