import type { createKernel } from "unkernel/web";
import { config, demoName } from "./config";
import { errorMessage } from "./error-message";
import { connectServiceWorker, hasStaleWorker, resetServiceWorker, takeControl, waitForApp } from "./proxy";
import { createStore } from "./store";

export type Kernel = Awaited<ReturnType<typeof createKernel>>;

// Loaded apart from the page's own code, which then shows the guide without waiting for it.
const unkernel = () => import("unkernel/web");
export type Phase = "off" | "busy" | "on" | "fault";
/** "unreachable" means the page has no service worker to carry the app's requests. */
type AppState = "waiting" | "ready" | "unreachable";

interface Machine {
  phase: Phase;
  vm?: Kernel;
  app: AppState;
  /** While app is "waiting": how long, in milliseconds, and why the last try failed. */
  appWait?: { waited: number; error: string };
  unsupported?: string[];
  error?: string;
}

// The IndexedDB store that keeps the visitor's writes on top of disk.img.
// Named per demo, since demos served one after another from the same dev server share an origin.
const DISK_STORE = `demoer-disk-${demoName}`;
const image = (name: string) => new URL(`/_demoer/images/${name}`, location.href).href;

const machine = createStore<Machine>({ phase: "off", app: "waiting" });
const update = (next: Partial<Machine>) => machine.set({ ...machine.get(), ...next });

export const useMachine = machine.use;

export async function start() {
  try {
    const { checkSupport, createKernel } = await unkernel();
    const support = await checkSupport();
    if (!support.ok) {
      update({ phase: "fault", unsupported: support.problems });
      return;
    }
    update({ phase: "busy" });
    // Before the stale check: it can only ask a worker that controls the page, and the one that takes over a force-reloaded page may be stale.
    await takeControl(!!config.app);
    // A stale worker can break even the kernel's image downloads, so it is replaced before booting, once per session so a failure cannot loop.
    if (await hasStaleWorker()) {
      if (!sessionStorage.getItem("demoer-sw-replaced")) {
        sessionStorage.setItem("demoer-sw-replaced", "1");
        await resetServiceWorker();
        return;
      }
    } else {
      sessionStorage.removeItem("demoer-sw-replaced");
    }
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
    update({ phase: "on", vm });

    if (!config.app) return;
    if (!(await proxied)) {
      update({ app: "unreachable" });
      return;
    }
    await waitForApp(vm, config.app.port, config.app.path, (waited, error) => update({ appWait: { waited, error } }));
    update({ app: "ready", appWait: undefined });
  } catch (err) {
    update({ phase: "fault", error: errorMessage(err) });
  }
}

export async function reset() {
  await machine.get().vm?.stop();
  await (await unkernel()).resetHttpDisk(DISK_STORE);
  location.reload();
}
