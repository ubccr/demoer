import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bundledKernelUrl } from "unkernel/node";
import { bundleFiles } from "./embedded";
import { CliError } from "./errors";

/** The kernel's path: unkernel's own from the source, and in a compiled demoer the web app's copy, the same file, so the binary holds it only once. */
function kernelPath() {
  if (!globalThis.__DEMOER_EMBEDDED__) return fileURLToPath(bundledKernelUrl);
  for (const [name, file] of bundleFiles("app")) if (/^_demoer\/assets\/unkernel-[\w-]+\.wasm$/.test(name)) return file;
  throw new CliError("This demoer binary has no kernel in it.");
}

export const loadKernel = () => WebAssembly.compile(readFileSync(kernelPath()));
