/** Whether a link or image points outside the demo's pages: a URL with a scheme, an absolute path or an anchor. */
export const isExternal = (target: string) => /^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith("/") || target.startsWith("#");

/** Maps an image path relative to the demo's pages folder to where the build puts it, leaving anything else untouched. */
export function assetUrl(src: string) {
  return isExternal(src) ? src : `/_demoer/content/${src.replace(/^\.\//, "")}`;
}
