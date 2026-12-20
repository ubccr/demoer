import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { readContent, renderIndex } from "./content";
import { demoPaths, shown } from "./demos";
import { debianImage } from "./distro";
import { bundleFiles } from "./embedded";
import { copySparse } from "./files";
import { isPageAsset } from "./pages";
import { step } from "./progress";

/** Writes a demo's site into dist/<demo>/: the prebuilt app with the demo's content in its page, the page images, and the two disk images. */
export async function buildSite(demo: string) {
  const paths = demoPaths(demo);
  const content = readContent(demo);
  const out = paths.dist;
  const write = (relative: string, data: string | Buffer) => {
    const to = path.join(out, relative);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data);
  };

  const images = path.join(out, "_demoer/images");
  // Images are left in place, so the build only rewrites one that changed, and a site being served keeps answering from them meanwhile.
  for (const entry of fs.existsSync(out) ? fs.readdirSync(out) : []) if (entry !== "_demoer") fs.rmSync(path.join(out, entry), { recursive: true });
  for (const entry of fs.existsSync(path.join(out, "_demoer")) ? fs.readdirSync(path.join(out, "_demoer")) : []) {
    if (entry !== "images") fs.rmSync(path.join(out, "_demoer", entry), { recursive: true });
  }

  const app = bundleFiles("app");
  for (const [relative, file] of app) {
    if (relative === "_demoer/index.html" || relative === "_demoer/index.html.gz") continue;
    // Read and written, since copyFileSync cannot read the files inside a compiled binary.
    write(relative, fs.readFileSync(file));
  }
  const index = renderIndex(fs.readFileSync(app.get("_demoer/index.html")!, "utf8"), content);
  write("_demoer/index.html", index);
  write("_demoer/index.html.gz", zlib.gzipSync(index, { level: 9 }));

  for (const name of fs.existsSync(paths.pages) ? fs.readdirSync(paths.pages) : []) {
    if (isPageAsset(name)) write(`_demoer/content/${name}`, fs.readFileSync(path.join(paths.pages, name)));
  }

  await copyImage("the Debian image", await debianImage(), path.join(images, "debian.erofs"));
  if (fs.existsSync(paths.disk)) await copyImage(`the ${demo} disk`, paths.disk, path.join(images, demo, "disk.img"));
  else console.warn(`${shown(paths.disk)} is not built, so the site has no machine: run demoer image ${demo}.`);
  for (const entry of fs.readdirSync(images)) if (entry !== "debian.erofs" && entry !== demo) fs.rmSync(path.join(images, entry), { recursive: true });
  return out;
}

/** Hard-links an image into the site, or copies it where links fail, such as across file systems; skipped when the site's file already has the image's size and modification time, which nginx's ETag comes from. */
async function copyImage(label: string, from: string, to: string) {
  const source = fs.statSync(from);
  const copy = fs.statSync(to, { throwIfNoEntry: false });
  if (copy && copy.size === source.size && Math.floor(copy.mtimeMs / 1000) === Math.floor(source.mtimeMs / 1000)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const temp = `${to}.copying`;
  fs.rmSync(temp, { force: true });
  try {
    fs.linkSync(from, temp);
    fs.renameSync(temp, to);
    return;
  } catch (err) {
    if (!LINK_FAILURES.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
  }
  const copying = step(`Copying ${label}`);
  try {
    await copySparse(from, temp, (fraction) => copying.message(`Copying ${label}: ${Math.round(fraction * 100)}%`));
    fs.renameSync(temp, to);
  } catch (err) {
    copying.fail("Copy failed");
    throw err;
  }
  copying.done(`Copied ${label}`);
}

const LINK_FAILURES = new Set(["EXDEV", "EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "EMLINK", "ENOSYS"]);
