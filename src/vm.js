import { createKernel, resetHttpDisk } from "unkernel/web";

// The IndexedDB store that keeps the visitor's writes on top of disk.img.
const DISK_STORE = "demoer-disk";
const image = (name) => new URL(`/_demoer/images/${name}`, location.href).href;

export async function boot(memoryMiB) {
  const vm = await createKernel({
    worker: true,
    memoryMiB,
    distro: image("debian.erofs"),
    disks: [{ kind: "http", url: image("disk.img"), persist: DISK_STORE }],
  });
  await vm.exec("true");
  return vm;
}

export async function reset(vm) {
  await vm.stop();
  await resetHttpDisk(DISK_STORE);
}
