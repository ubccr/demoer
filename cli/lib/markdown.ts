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
