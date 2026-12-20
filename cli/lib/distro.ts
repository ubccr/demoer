import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import unkernel from "unkernel/package.json" with { type: "json" };
import { bytes } from "./progress";

// fetchDistro reads its own package.json to find this URL, which a compiled demoer does not have on disk, so demoer always gives it.
const RELEASE_URL = `https://github.com/pithings/unkernel/releases/download/v${unkernel.version}/`;

// fetchDistro asks GitHub for its list of images on every call, even with the image in its cache, so demoer looks there first. It keeps the image under url-<hash of the URL> when given one, and under v<version> when it finds the URL itself, as unkernel's own CLI does.
function cachedImage() {
  const cache = process.env.UNKERNEL_CACHE_DIR
    ? path.resolve(process.env.UNKERNEL_CACHE_DIR)
    : process.env.XDG_CACHE_HOME && path.isAbsolute(process.env.XDG_CACHE_HOME)
      ? path.join(process.env.XDG_CACHE_HOME, "unkernel")
      : path.join(os.homedir(), ".cache", "unkernel");
  const tags = [`url-${createHash("sha256").update(RELEASE_URL).digest("hex").slice(0, 12)}`, `v${unkernel.version}`];
  return tags.map((tag) => path.join(cache, tag, "debian.erofs")).find((file) => fs.existsSync(file));
}

/** The path of unkernel's Debian image, downloading it into the per-user cache the first time. */
export async function debianImage() {
  const cached = cachedImage();
  if (cached) return cached;
  const { fetchDistro } = await import("unkernel/node");
  let bar: ReturnType<typeof bytes> | undefined;
  try {
    const file = await fetchDistro("debian", {
      releaseUrl: RELEASE_URL,
      onProgress(event) {
        if (event.stage !== "download" || !event.total || event.loaded === undefined) return;
        bar ??= bytes("Downloading Debian", event.total);
        bar.update(event.loaded);
      },
    });
    bar?.done(`Downloaded Debian into ${path.dirname(file).replace(os.homedir(), "~")}, once for every project`);
    return file;
  } catch (err) {
    bar?.fail("Download failed");
    throw err;
  }
}
