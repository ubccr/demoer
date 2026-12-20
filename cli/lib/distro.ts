import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import unkernel from "unkernel/package.json" with { type: "json" };
import { bytes } from "./progress";

// Where unkernel's fetchDistro keeps the image; it works this out from its own package.json, which a compiled demoer does not have on disk.
function cacheDir() {
  if (process.env.UNKERNEL_CACHE_DIR) return path.resolve(process.env.UNKERNEL_CACHE_DIR);
  if (process.env.XDG_CACHE_HOME && path.isAbsolute(process.env.XDG_CACHE_HOME)) return path.join(process.env.XDG_CACHE_HOME, "unkernel");
  return path.join(os.homedir(), ".cache", "unkernel");
}

/** The path of unkernel's Debian image, downloading it into the per-user cache the first time. */
export async function debianImage() {
  const cached = path.join(cacheDir(), `v${unkernel.version}`, "debian.erofs");
  if (fs.existsSync(cached)) return cached;
  const { fetchDistro } = await import("unkernel/node");
  let bar: ReturnType<typeof bytes> | undefined;
  try {
    const file = await fetchDistro("debian", {
      releaseUrl: `https://github.com/pithings/unkernel/releases/download/v${unkernel.version}/`,
      onProgress(event) {
        if (event.stage !== "download" || !event.total || event.loaded === undefined) return;
        bar ??= bytes("Downloading Debian", event.total);
        bar.update(event.loaded);
      },
    });
    bar?.done(`Downloaded Debian into ${path.dirname(cached).replace(os.homedir(), "~")}, once for every project`);
    return file;
  } catch (err) {
    bar?.fail("Download failed");
    throw err;
  }
}
