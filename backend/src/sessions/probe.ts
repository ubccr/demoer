import * as tls from "node:tls";

const PROBE_TIMEOUT_MS = 1000;

/** Decides http or https by attempting a TLS handshake. Returns null when nothing is listening yet, so that answer is not cached. A plain-HTTP server either rejects the ClientHello or ignores it until the timeout. */
export function probeProtocol(port: number): Promise<"http" | "https" | null> {
  return new Promise((resolve) => {
    const sock = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false });
    const finish = (result: "http" | "https" | null) => {
      sock.destroy();
      resolve(result);
    };
    sock.setTimeout(PROBE_TIMEOUT_MS, () => finish("http"));
    sock.once("secureConnect", () => finish("https"));
    sock.once("error", (err: NodeJS.ErrnoException) => finish(err.code === "ECONNREFUSED" ? null : "http"));
  });
}
