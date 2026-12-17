const sources = import.meta.glob<string>("/demo/pages/*.md", { eager: true, query: "?raw", import: "default" });
const assets = import.meta.glob<string>(["/demo/pages/*", "!/demo/pages/*.md"], { eager: true, query: "?url", import: "default" });

const number = (path: string) => Number.parseInt(path.split("/").pop()!, 10);

export const pages = Object.keys(sources)
  .sort((a, b) => number(a) - number(b))
  .map((path) => sources[path]);

/** Maps an image path relative to demo/pages to its built URL, leaving anything else untouched. */
export function assetUrl(src: string) {
  return assets[`/demo/pages/${src.replace(/^\.\//, "")}`] ?? src;
}
