import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString as plainText } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { visit } from "unist-util-visit";

// The parser and GitHub extensions the guide renders with, through react-markdown and remark-gfm.
const parse = (text: string): Root => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });

export interface Link {
  target: string;
  image: boolean;
  /** 1-based. */
  line: number;
}

/** Every link and image, with the target a reference link gets from its definition. */
export function findLinks(text: string): Link[] {
  const tree = parse(text);
  const definitions = new Map<string, string>();
  visit(tree, "definition", (node) => void definitions.set(node.identifier, node.url));
  const links: Link[] = [];
  visit(tree, (node) => {
    const line = node.position?.start.line ?? 1;
    if (node.type === "link" || node.type === "image") links.push({ target: node.url, image: node.type === "image", line });
    if (node.type === "linkReference" || node.type === "imageReference") {
      const target = definitions.get(node.identifier);
      if (target !== undefined) links.push({ target, image: node.type === "imageReference", line });
    }
  });
  return links;
}

/** The text of the first level-1 heading, which names the page in the guide's contents menu. */
export function findTitle(text: string) {
  let title: string | undefined;
  visit(parse(text), "heading", (node) => {
    if (node.depth === 1 && title === undefined) title = plainText(node).trim() || undefined;
  });
  return title;
}

/** Rewrites the page number in each #N link and link definition to renumber(N). */
export function renumberLinks(text: string, renumber: (page: number) => number) {
  const edits: { at: number; page: string }[] = [];
  visit(parse(text), (node) => {
    if (node.type !== "link" && node.type !== "definition") return;
    const page = node.url.match(/^#(\d+)$/)?.[1];
    const start = node.position?.start.offset;
    if (!page || start === undefined) return;
    // The URL is the first "#N" after the link's text or the definition's label, so a title after it cannot match.
    const after = node.type === "link" ? (node.children.at(-1)?.position?.end.offset ?? start + 1) : text.indexOf("]:", start);
    const at = text.indexOf(`#${page}`, after);
    if (at >= 0) edits.push({ at: at + 1, page });
  });
  let out = text;
  for (const { at, page } of edits.sort((a, b) => b.at - a.at)) out = out.slice(0, at) + renumber(Number(page)) + out.slice(at + page.length);
  return out;
}
