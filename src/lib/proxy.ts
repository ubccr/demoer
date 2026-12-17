import { CookieJar, guestRequest } from "./guest-http";
import { guestWebSocket } from "./guest-ws";
import type { Kernel } from "./machine";

/** Registers the service worker and answers its requests for the app from the VM once vm resolves; false when the page has no service workers, which browsers only allow on localhost or HTTPS. */
export async function connectServiceWorker(vm: Promise<Kernel>, port: number) {
  const sw = navigator.serviceWorker;
  if (!sw) return false;
  const jar = new CookieJar();
  sw.addEventListener("message", async (event) => {
    const [reply] = event.ports;
    if (event.data?.type === "ws-open") {
      guestWebSocket(await vm, port, event.data, reply, jar);
      return;
    }
    if (event.data?.type !== "guest-http") return;
    const { method, path, headers, body } = event.data;
    try {
      const cookie = jar.header();
      const res = await guestRequest(await vm, port, { method, path, body, headers: cookie ? [...headers, ["cookie", cookie]] : headers });
      for (const [name, value] of res.headers) if (name === "set-cookie") jar.store(value);
      reply.postMessage({ ok: true, ...res }, [res.body.buffer]);
    } catch (err) {
      reply.postMessage({ ok: false, error: `Request to port ${port} failed: ${err instanceof Error ? err.message : err}` });
    }
  });
  await sw.register("/sw.js", { scope: "/" });
  await sw.ready;
  if (!sw.controller) await new Promise((resolve) => sw.addEventListener("controllerchange", resolve, { once: true }));
  sw.controller!.postMessage("vm-host");
  return true;
}

export async function waitForApp(vm: Kernel, port: number, path: string) {
  for (;;) {
    try {
      await guestRequest(vm, port, { method: "HEAD", path });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}
