import { AppCookies } from "./cookies";
import { errorMessage } from "./error-message";
import { guestFetch } from "./guest-http";
import { guestWebSocket } from "./guest-ws";
import type { Kernel } from "./machine";
import type { GuestHttpCancel, GuestHttpEvent, GuestHttpRequest, PageToWorker, WorkerToPage } from "./protocol";
import { fromGuestResponseHeaders, toGuestRequestHeaders } from "./proxy-headers";

/** Unregisters every service worker on this origin and reloads the page; the machine restarts but keeps its disk, which lives in IndexedDB. */
export async function resetServiceWorker() {
  for (const registration of (await navigator.serviceWorker?.getRegistrations()) ?? []) await registration.unregister();
  location.reload();
}

const toWorker = (worker: ServiceWorker, message: PageToWorker, transfer: Transferable[] = []) => worker.postMessage(message, transfer);

/** True when the worker in charge of this page is not Demoer's current one, such as an older version or another app's worker left on the same origin. */
export async function hasStaleWorker() {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return false;
  const { port1, port2 } = new MessageChannel();
  const answer = new Promise((resolve) => (port1.onmessage = (e) => resolve(e.data)));
  toWorker(worker, { type: "version" }, [port2]);
  return (await Promise.race([answer, new Promise((resolve) => setTimeout(resolve, 1000))])) !== __DEMOER_SW_VERSION__;
}

// Registered as /sw.js?no-app, the worker serves only the disk. Registering the same address again changes nothing.
const register = (sw: ServiceWorkerContainer, hasApp: boolean) => sw.register(hasApp ? "/sw.js" : "/sw.js?no-app", { scope: "/" });

/** Registers the service worker and waits until one controls this page, so that the machine started next reads its disk through it. Gives up after 5 seconds, since the machine also runs without it. */
export async function takeControl(hasApp: boolean) {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  const controlled = new Promise((resolve) => sw.addEventListener("controllerchange", resolve, { once: true }));
  const claim = async () => {
    await register(sw, hasApp);
    const { active } = await sw.ready;
    if (sw.controller) return;
    if (active) toWorker(active, { type: "claim" });
    await controlled;
  };
  await Promise.race([claim().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
}

/** Answers one of the worker's requests for the app from the guest, as the response arrives. */
async function relay(vm: Kernel, port: number, request: GuestHttpRequest, reply: MessagePort, cookies: AppCookies) {
  const post = (event: GuestHttpEvent, transfer: Transferable[] = []) => reply.postMessage(event, transfer);
  const abort = new AbortController();
  reply.onmessage = (e: MessageEvent<GuestHttpCancel>) => e.data?.type === "cancel" && abort.abort();
  try {
    const { pathname } = new URL(request.path, location.origin);
    const headers = toGuestRequestHeaders(request.headers, { port, pageOrigin: location.origin });
    const cookie = cookies.header(pathname);
    if (cookie) headers.push(["cookie", cookie]);
    for await (const event of guestFetch(vm, port, { ...request, headers }, abort.signal)) {
      if (event.type === "head") {
        // Before the worker gets the head, so the cookies are set when the page that asked reads document.cookie.
        cookies.apply(event.headers, pathname);
        post({ ...event, headers: fromGuestResponseHeaders(event.headers, { port }) });
      } else if (event.type === "end") post(event);
      else {
        const chunk = event.chunk.slice();
        post({ type: "data", chunk }, [chunk.buffer]);
      }
    }
  } catch (err) {
    if (!abort.signal.aborted) post({ type: "error", message: `Request to port ${port} failed: ${errorMessage(err)}` });
  } finally {
    reply.close();
  }
}

/** Registers the service worker and answers its requests for the app from the VM once vm resolves; false when the page has no service workers, which browsers only allow on localhost or HTTPS. */
export async function connectServiceWorker(vm: Promise<Kernel>, port: number) {
  const sw = navigator.serviceWorker;
  if (!sw) return false;
  const cookies = new AppCookies();
  sw.addEventListener("message", async (event: MessageEvent<WorkerToPage>) => {
    const [reply] = event.ports;
    if (event.data?.type === "ws-open") guestWebSocket(await vm, port, event.data, reply, cookies);
    else if (event.data?.type === "guest-http") relay(await vm, port, event.data, reply, cookies);
  });
  const registration = await register(sw, true);
  await sw.ready;
  // A newer /sw.js still installing takes over within moments (skipWaiting, claim); until then the old one would answer the Site tab. Bounded, because Safari does not always settle the worker's update events.
  if (registration.installing || registration.waiting) {
    await Promise.race([new Promise((resolve) => sw.addEventListener("controllerchange", resolve, { once: true })), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
  if (registration.active) toWorker(registration.active, { type: "vm-host" });
  return true;
}

/** Waits until the app answers on port, calling onRetry with how long it has waited and why the last attempt failed. */
export async function waitForApp(vm: Kernel, port: number, path: string, onRetry: (waited: number, error: string) => void) {
  const started = performance.now();
  for (;;) {
    try {
      for await (const event of guestFetch(vm, port, { method: "HEAD", path })) if (event.type === "head") return;
    } catch (err) {
      onRetry(performance.now() - started, errorMessage(err));
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}
