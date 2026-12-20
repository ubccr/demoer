import { useContent } from "./content";

export function usePages() {
  return useContent().pages;
}

/** Maps an image path relative to the demo's pages folder to where the build puts it, leaving anything else untouched. */
export function assetUrl(src: string) {
  if (/^[a-z][a-z\d+.-]*:/i.test(src) || src.startsWith("/") || src.startsWith("#")) return src;
  return `/_demoer/content/${src.replace(/^\.\//, "")}`;
}
