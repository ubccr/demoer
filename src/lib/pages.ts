const sources = import.meta.glob<string>("@demo/pages/*.md", { eager: true, query: "?raw", import: "default" });
const assets = import.meta.glob<string>(["@demo/pages/*", "!@demo/pages/*.md"], { eager: true, query: "?url", import: "default" });

const name = (path: string) => path.split("/").pop()!;
const assetsByName = new Map(Object.entries(assets).map(([path, url]) => [name(path), url]));

export const pages = Object.keys(sources)
  .sort((a, b) => Number.parseInt(name(a), 10) - Number.parseInt(name(b), 10))
  .map((path) => sources[path]);

export const titles = pages.map((markdown, i) => markdown.match(/^# (.+)$/m)?.[1].trim() ?? `Page ${i + 1}`);

/** Maps an image path relative to the demo's pages folder to its built URL, leaving anything else untouched. */
export function assetUrl(src: string) {
  return assetsByName.get(src.replace(/^\.\//, "")) ?? src;
}
