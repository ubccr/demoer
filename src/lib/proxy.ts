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
  const registration = await sw.register("/sw.js", { scope: "/", updateViaCache: "none" });
  await registration.update();
  (await activeWorker(registration)).postMessage("vm-host");
  return true;
}

// ready resolves with whichever worker is active, which may be an older version still in charge while the new one installs.
async function activeWorker(registration: ServiceWorkerRegistration) {
  for (;;) {
    const pending = registration.installing ?? registration.waiting;
    if (!pending && registration.active) return registration.active;
    await new Promise((resolve) => (pending ?? registration).addEventListener(pending ? "statechange" : "updatefound", resolve, { once: true }));
  }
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
