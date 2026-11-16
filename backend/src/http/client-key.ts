import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { logger } from "../debug.js";

// Reverse proxies between the internet and this server. The Traefik setup in deploy/ is exactly one hop; set to 0 when the server is reached directly.
const TRUSTED_PROXY_HOPS = Math.max(
    0,
    Math.trunc(Number(process.env.TRUSTED_PROXY_HOPS ?? 1)) || 0,
);

// Only for a proxy on a separate, publicly addressed machine: loopback and private addresses are trusted without configuration.
const TRUSTED_PROXY_ADDRS = new Set(
    (process.env.TRUSTED_PROXY_ADDRS ?? "")
        .split(",")
        .map((addr) => addr.trim().toLowerCase())
        .filter(Boolean),
);

// Node reports an IPv4 peer on a dual-stack socket as ::ffff:127.0.0.1, so normalise before matching.
function isTrustedPeer(address: string): boolean {
    const addr = address.toLowerCase().replace(/^::ffff:/, "");
    if (TRUSTED_PROXY_ADDRS.has(addr)) return true;
    if (addr === "::1" || addr.startsWith("127.")) return true;
    if (addr.startsWith("10.") || addr.startsWith("192.168.")) return true;
    const twelve = /^172\.(\d{1,3})\./.exec(addr); // 172.16.0.0/12
    if (twelve && Number(twelve[1]) >= 16 && Number(twelve[1]) <= 31) return true;
    if (addr.startsWith("fc") || addr.startsWith("fd")) return true; // fc00::/7
    return false;
}

// Throttled: the trigger is a header an untrusted client controls.
let lastForwardedWarnAt = 0;

// X-Forwarded-For is attacker-controlled on the left, so count from the right, one entry per proxy; the leftmost entry let anyone reset their own rate-limit bucket. Read the header only when the peer is a trusted proxy, or a directly exposed server counts into a header the caller wrote.
export function clientKey(c: Context): string {
    const socketAddress = getConnInfo(c).remote.address ?? "unknown";
    if (TRUSTED_PROXY_HOPS === 0) return socketAddress;

    if (!isTrustedPeer(socketAddress)) {
        if (c.req.header("x-forwarded-for") && Date.now() - lastForwardedWarnAt > 60_000) {
            lastForwardedWarnAt = Date.now();
            logger.warn(
                { peer: socketAddress },
                "ignoring X-Forwarded-For from an untrusted peer — set TRUSTED_PROXY_HOPS=0 if nothing proxies to this server, or add the proxy to TRUSTED_PROXY_ADDRS",
            );
        }
        return socketAddress;
    }

    const hops =
        c.req
            .header("x-forwarded-for")
            ?.split(",")
            .map((hop) => hop.trim())
            .filter(Boolean) ?? [];
    // Fewer entries than proxies means the header did not come from our own chain, so none of it is trustworthy.
    return hops[hops.length - TRUSTED_PROXY_HOPS] ?? socketAddress;
}
