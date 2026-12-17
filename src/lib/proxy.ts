import { CookieJar, guestRequest } from "./guest-http";
import { guestWebSocket } from "./guest-ws";
import type { Kernel } from "./machine";

// Must match VERSION in public/sw.js.
const SW_VERSION = "demoer-sw/1";

/** Unregisters every service worker on this origin and reloads the page; the machine restarts but keeps its disk, which lives in IndexedDB. */
export async function resetServiceWorker() {
  for (const registration of (await navigator.serviceWorker?.getRegistrations()) ?? []) await registration.unregister();
  location.reload();
}

/** True when the worker in charge of this page is not Demoer's current one, such as an older version or another app's worker left on the same origin. */
export async function hasStaleWorker() {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return false;
  const { port1, port2 } = new MessageChannel();
  const answer = new Promise((resolve) => (port1.onmessage = (e) => resolve(e.data)));
  worker.postMessage({ type: "version" }, [port2]);
  return (await Promise.race([answer, new Promise((resolve) => setTimeout(resolve, 1000))])) !== SW_VERSION;
}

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
  const registration = await sw.register("/sw.js", { scope: "/" });
  await sw.ready;
  // A newer /sw.js still installing takes over within moments (skipWaiting, claim); until then the old one would answer the Site tab. Bounded, because Safari does not always settle the worker's update events.
  if (registration.installing || registration.waiting) {
    await Promise.race([new Promise((resolve) => sw.addEventListener("controllerchange", resolve, { once: true })), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
  registration.active?.postMessage("vm-host");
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
