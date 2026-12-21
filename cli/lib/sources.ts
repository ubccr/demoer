import fs from "node:fs";
import path from "node:path";
import { demoPaths, shown } from "./demos";
import { listFiles, sha256 } from "./files";

type Sources = Record<string, { size: number; mtimeMs: number; sha256: string }>;

const hashFile = (file: string) => sha256(fs.readFileSync(file));

const statFiles = (dir: string) => new Map(listFiles(dir).map((name) => [name, fs.statSync(path.join(dir, name))]));

/** Hashes every file in the demo's image/ folder, as a build starts from it. */
export function snapshotSources(demo: string): Sources {
  const dir = demoPaths(demo).image;
  return Object.fromEntries([...statFiles(dir)].map(([name, stat]) => [name, { size: stat.size, mtimeMs: stat.mtimeMs, sha256: hashFile(path.join(dir, name)) }]));
}

const recordFile = (demo: string) => path.join(path.dirname(demoPaths(demo).disk), "sources.json");

export function saveSources(demo: string, sources: Sources) {
  fs.writeFileSync(recordFile(demo), `${JSON.stringify(sources, null, 2)}\n`);
}

export type ImageState = { state: "missing" } | { state: "built" } | { state: "stale"; file: string; change: "changed" | "added" | "removed" };

/** Whether disk.img exists, and if so whether the files in image/ still have the content it was built from; a disk with no record of its sources counts as built from none. */
export function imageState(demo: string): ImageState {
  const paths = demoPaths(demo);
  if (!fs.existsSync(paths.disk)) return { state: "missing" };
  const record = recordFile(demo);
  const sources: Sources = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, "utf8")) : {};
  const current = statFiles(paths.image);
  let touched = false;
  for (const [name, stat] of current) {
    const source = sources[name];
    const file = path.join(paths.image, name);
    if (!source) return { state: "stale", file, change: "added" };
    if (source.size !== stat.size) return { state: "stale", file, change: "changed" };
    if (source.mtimeMs === stat.mtimeMs) continue;
    if (hashFile(file) !== source.sha256) return { state: "stale", file, change: "changed" };
    // Same content with a new time, as after a git checkout: kept, so the file is not hashed again next time.
    source.mtimeMs = stat.mtimeMs;
    touched = true;
  }
  const removed = Object.keys(sources).find((name) => !current.has(name));
  if (removed) return { state: "stale", file: path.join(paths.image, removed), change: "removed" };
  if (touched) saveSources(demo, sources);
  return { state: "built" };
}

const CHANGES = { changed: "changed", added: "was added", removed: "was removed" };

export const staleMessage = (demo: string, image: Extract<ImageState, { state: "stale" }>) =>
  `${shown(image.file)} ${CHANGES[image.change]} since it was built: run demoer image ${demo} to rebuild it`;
