import fs from "node:fs";
import path from "node:path";
import { readContent, renderIndex } from "./content";
import { demoPaths, shown } from "./demos";
import { debianImage } from "./distro";
import { appPage, bundleFiles } from "./embedded";
import { CliError } from "./errors";
import { isPageAsset } from "./pages";

/** Writes a demo's site into dist/<demo>/: the prebuilt app with the demo's content in its page, the page images, and the two disk images. */
export async function buildSite(demo: string, { index: hasIndex = false } = {}) {
  const paths = demoPaths(demo);
  const content = { ...readContent(demo), ...(hasIndex && { index: true }) };
  const out = paths.dist;
  fs.rmSync(out, { recursive: true, force: true });

  const app = bundleFiles("app");
  for (const [relative, file] of app) {
    if (relative !== "_demoer/index.html" && relative !== "_demoer/index.html.gz") await Bun.write(path.join(out, relative), Bun.file(file));
  }
  const index = renderIndex(await Bun.file(appPage(app)).text(), content);
  await Bun.write(path.join(out, "_demoer/index.html"), index);
  await Bun.write(path.join(out, "_demoer/index.html.gz"), Bun.gzipSync(index, { level: 9 }));

  const pageFiles = fs.existsSync(paths.pages) ? fs.readdirSync(paths.pages, { withFileTypes: true }) : [];
  for (const { name } of pageFiles.filter((entry) => entry.isFile() && isPageAsset(entry.name))) {
    await Bun.write(path.join(out, "_demoer/content", name), Bun.file(path.join(paths.pages, name)));
  }

  const images = path.join(out, "_demoer/images");
  fs.mkdirSync(path.join(images, demo), { recursive: true });
  linkDebian(await debianImage(), path.join(images, "debian.erofs"));
  if (fs.existsSync(paths.disk)) linkDisk(paths.disk, path.join(images, demo, "disk.img"));
  else console.warn(`${shown(paths.disk)} is not built, so the site has no machine: run demoer image ${demo}.`);
  return out;
}

function linkDebian(from: string, to: string) {
  try {
    fs.linkSync(from, to);
  } catch {
    // The per-user cache can be on another file system, where a link fails. The copy takes the image's modification time, since nginx derives the ETag from it and visitors' saved changes are dropped when the ETag changes.
    fs.copyFileSync(from, to);
    const { atime, mtime } = fs.statSync(from);
    fs.utimesSync(to, atime, mtime);
  }
}

/** Links rather than copies, because the disk is a 4 GiB sparse file and a copy would write out its holes. */
function linkDisk(from: string, to: string) {
  try {
    fs.linkSync(from, to);
  } catch (err) {
    throw new CliError(`Could not link ${shown(from)} into ${shown(path.dirname(to))}/: .demoer/ and dist/ must be on one file system that has hard links.`, { cause: err });
  }
}
