import fs from "node:fs";
import path from "node:path";
import { readContent, renderIndex } from "./content";
import { demoPaths, shown } from "./demos";
import { debianImage } from "./distro";
import { appPage, bundleFiles } from "./embedded";
import { CliError } from "./errors";
import { packDisk } from "./pack";
import { isPageAsset } from "./pages";
import { placeImage } from "./place";

/** Stops a build from replacing files that demoer did not write, as a mistyped --out could otherwise. */
export function requireReplaceable(out: string, demos: string[], index: boolean) {
  for (const dir of demos.map((demo) => path.join(out, demo))) {
    if (fs.existsSync(dir) && !fs.existsSync(path.join(dir, "_demoer")) && !(fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length === 0))
      throw new CliError(`${shown(dir)} was not built by demoer, so it is left alone and nothing is built: move it away, or build into another folder with --out.`);
  }
  const page = path.join(out, "index.html");
  if (index && fs.existsSync(page) && !fs.readFileSync(page, "utf8").includes('<ul class="demos">'))
    throw new CliError(`${shown(page)} was not built by demoer, so it is left alone and nothing is built: move it away, or build into another folder with --out.`);
}

/** Builds a demo's site into <out>/<demo>/. The old site is served until the new one is complete, then replaced. */
export async function buildSite(demo: string, out: string, { index = false } = {}) {
  const site = path.join(out, demo);
  // Beside the site, so they are on one file system and a rename can swap them; a web server never serves a name starting with a dot as a demo.
  const building = path.join(out, `.${demo}.building`);
  const old = path.join(out, `.${demo}.old`);
  fs.rmSync(building, { recursive: true, force: true });
  try {
    await writeSite(demo, building, site, index);
    fs.rmSync(old, { recursive: true, force: true });
    const replacing = fs.existsSync(site);
    if (replacing) fs.renameSync(site, old);
    try {
      fs.renameSync(building, site);
    } catch (err) {
      if (replacing) fs.renameSync(old, site);
      throw err;
    }
    fs.rmSync(old, { recursive: true, force: true });
  } catch (err) {
    fs.rmSync(building, { recursive: true, force: true });
    throw err;
  }
}

/** Writes the prebuilt app with the demo's content in its page, the page images, and the disk images. */
async function writeSite(demo: string, out: string, previous: string, hasIndex: boolean) {
  const paths = demoPaths(demo);
  const content = { ...readContent(demo), ...(hasIndex && { index: true }) };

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
  const place = (from: string, file: string) => placeImage(from, path.join(images, file), path.join(previous, "_demoer/images", file));
  place(await debianImage(), "debian.erofs");
  if (fs.existsSync(paths.disk)) {
    const pack = await packDisk(demo, paths.disk);
    place(paths.disk, `${demo}/disk.img`);
    place(pack, `${demo}/${path.basename(pack)}`);
  } else console.warn(`${shown(paths.disk)} is not built, so the site has no machine: run demoer image ${demo}.`);
}
