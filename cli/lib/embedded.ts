import fs from "node:fs";
import path from "node:path";
import { CliError } from "./errors";
import { listFiles } from "./files";

declare global {
  /** Set by the release build's entry point: for each bundle, a map from a file's path in it to where the binary holds the file. */
  var __DEMOER_EMBEDDED__: Record<string, Record<string, string>> | undefined;
  var __DEMOER_VERSION__: string | undefined;
}

export const repo = path.resolve(import.meta.dirname, "../..");

/** Where each embedded bundle comes from in this repository; scripts/release.ts embeds the same folders. */
export const BUNDLES = { app: ".demoer/app", nginx: "demos/nginx", blank: "templates/blank" } as const;
export type Bundle = keyof typeof BUNDLES;
export const TEMPLATES = ["nginx", "blank"] as const satisfies Bundle[];

/** A bundle's files, by their path in it: from the binary when demoer is compiled, otherwise from this repository. */
export function bundleFiles(bundle: Bundle): Map<string, string> {
  const embedded = globalThis.__DEMOER_EMBEDDED__?.[bundle];
  if (embedded) return new Map(Object.entries(embedded));
  const dir = path.join(repo, BUNDLES[bundle]);
  if (!fs.existsSync(dir)) {
    throw new CliError(bundle === "app" ? "The web app is not built: run bun run build:app in the demoer repository." : `${dir} is missing.`);
  }
  return new Map(listFiles(dir).map((file) => [file, path.join(dir, file)]));
}

/** Where the web app's page is, which a build or a server puts a demo's content into. */
export function appPage(app: Map<string, string>) {
  const file = app.get("_demoer/index.html");
  if (!file) throw new CliError("The web app has no _demoer/index.html: build it again with bun run build:app in the demoer repository.");
  return file;
}
