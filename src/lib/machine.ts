import { useSyncExternalStore } from "react";
import type { createKernel } from "unkernel/web";
import { config, demoName } from "./config";
import { connectServiceWorker, hasStaleWorker, resetServiceWorker, waitForApp } from "./proxy";

export type Kernel = Awaited<ReturnType<typeof createKernel>>;

// Loaded apart from the page's own code, which then shows the guide without waiting for it.
const unkernel = () => import("unkernel/web");
export type Phase = "off" | "busy" | "on" | "fault";
/** "unreachable" means the page has no service worker to carry the app's requests. */
export type AppState = "waiting" | "ready" | "unreachable";

export interface Machine {
  phase: Phase;
  status: string;
  vm?: Kernel;
  app: AppState;
  /** While app is "waiting": how long, in milliseconds, and why the last try failed. */
  appWait?: { waited: number; error: string };
  unsupported?: string[];
}

// The IndexedDB store that keeps the visitor's writes on top of disk.img.
// Named per demo, since demos served one after another from the same dev server share an origin.
const DISK_STORE = `demoer-disk-${demoName}`;
const image = (name: string) => new URL(`/_demoer/images/${name}`, location.href).href;

let machine: Machine = { phase: "off", status: "", app: "waiting" };
const listeners = new Set<() => void>();

function update(next: Partial<Machine>) {
  machine = { ...machine, ...next };
  for (const listener of listeners) listener();
}

export function useMachine() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => machine,
  );
}

export async function start() {
  const started = performance.now();
  const seconds = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;
  try {
    const { checkSupport, createKernel } = await unkernel();
    const support = await checkSupport();
    if (!support.ok) {
      update({ phase: "fault", status: "This browser can't run the machine.", unsupported: support.problems });
      return;
    }
    // A stale worker can break even the kernel's image downloads, so it is replaced before booting, once per session so a failure cannot loop.
    if (await hasStaleWorker()) {
      if (!sessionStorage.getItem("demoer-sw-replaced")) {
        sessionStorage.setItem("demoer-sw-replaced", "1");
        update({ status: "Replacing an outdated service worker…" });
        await resetServiceWorker();
        return;
      }
    } else {
      sessionStorage.removeItem("demoer-sw-replaced");
    }
    update({ phase: "busy", status: "Booting the kernel…" });
    let booted!: (vm: Kernel) => void;
    const vmReady = new Promise<Kernel>((resolve) => (booted = resolve));
    const proxied = config.app ? connectServiceWorker(vmReady, config.app.port) : Promise.resolve(false);

    const vm = await createKernel({
      worker: true,
      memoryMiB: config.memoryMiB,
      distro: image("debian.erofs"),
      disks: [{ kind: "http", url: image(`${demoName}/disk.img`), persist: DISK_STORE }],
    });
    await vm.exec("true");
    booted(vm);
    const kernelUp = seconds();

    if (!config.app) {
      update({ phase: "on", status: `Ready in ${seconds()} (kernel ${kernelUp})`, vm });
      return;
    }
    update({ phase: "on", status: `Kernel up in ${kernelUp}, connecting the ${config.app.title} tab…`, vm });
    if (!(await proxied)) {
      update({ status: `Ready in ${seconds()} (kernel ${kernelUp})`, app: "unreachable" });
      return;
    }
    update({ status: `Kernel up in ${kernelUp}, waiting for ${config.app.title}…` });
    await waitForApp(vm, config.app.port, config.app.path, (waited, error) => update({ appWait: { waited, error } }));
    update({ status: `Ready in ${seconds()} (kernel ${kernelUp})`, app: "ready", appWait: undefined });
  } catch (err) {
    update({ phase: "fault", status: `The machine failed to start: ${err instanceof Error ? err.message : err}` });
  }
}

export async function reset() {
  await machine.vm?.stop();
  await (await unkernel()).resetHttpDisk(DISK_STORE);
  location.reload();
}
