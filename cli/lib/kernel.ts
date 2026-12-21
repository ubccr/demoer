import { bundledKernelUrl, loadKernelModule } from "unkernel/node";
import { bundleFiles } from "./embedded";
import { CliError } from "./errors";

/** Where the kernel is: unkernel's own from the source, and in a compiled demoer the web app's copy, the same file, so the binary holds it only once. */
function kernelSource() {
  if (!globalThis.__DEMOER_EMBEDDED__) return bundledKernelUrl;
  for (const [name, file] of bundleFiles("app")) if (/^_demoer\/assets\/unkernel-[\w-]+\.wasm$/.test(name)) return file;
  throw new CliError("This demoer binary has no kernel in it.");
}

export const loadKernel = () => loadKernelModule(kernelSource());
