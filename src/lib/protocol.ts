/** Messages between the service worker (src/sw/sw.ts), the demo page (src/lib/proxy.ts) and src/ws-shim.ts. */

export type Header = [name: string, value: string];

/** The service worker asks the page to relay one request to the app, with a MessagePort for the GuestHttpEvents that answer it. */
export interface GuestHttpRequest {
  type: "guest-http";
  method: string;
  /** The path and query, as the app sees them. */
  path: string;
  headers: Header[];
  body?: ArrayBuffer;
}

export type GuestHttpEvent =
  { type: "head"; status: number; statusText: string; headers: Header[] } | { type: "data"; chunk: Uint8Array<ArrayBuffer> } | { type: "end" } | { type: "error"; message: string };

/** Sent back on a GuestHttpRequest's port when the browser no longer wants the response, such as a closed EventSource. */
export interface GuestHttpCancel {
  type: "cancel";
}

/** The shim opens a WebSocket through the service worker, which passes it on to the page with the shim's MessagePort. */
export interface WsOpen {
  type: "ws-open";
  path: string;
  protocols: string[];
}

/** Between the shim and guestWebSocket, over the shim's MessagePort. */
export type ShimMessage =
  | { type: "open"; protocol: string }
  | { type: "message"; data: string | ArrayBuffer }
  | { type: "send"; data: string | ArrayBuffer }
  | { type: "close"; code: number; reason?: string; error?: boolean; wasClean?: boolean };

/** The page asks the worker in charge for its version, with a MessagePort for the answer. */
export interface VersionQuery {
  type: "version";
}

/** The page tells the worker it runs the machine, so the worker sends it the app's requests. */
export interface VmHost {
  type: "vm-host";
}

/** The page asks to be controlled by the worker, which a forced reload leaves it without. */
export interface Claim {
  type: "claim";
}

export type PageToWorker = VersionQuery | VmHost | Claim;
export type WorkerToPage = GuestHttpRequest | WsOpen;

/** The value of a header, by its lower-case name. */
export const header = (headers: Header[], name: string) => headers.find(([n]) => n.toLowerCase() === name)?.[1];
