import fs from "node:fs";
import path from "node:path";
import type { DemoContent } from "../../src/lib/demo-schema";
import { demoPaths, readConfig } from "./demos";
import { findTitle } from "./markdown";
import { readPageFiles } from "./pages";

/** The demo as the page reads it: its config, and its pages in order with their titles. */
export function readContent(demo: string): DemoContent {
  const paths = demoPaths(demo);
  const { numbered } = readPageFiles(paths.pages);
  const pages = [...numbered]
    .sort(([a], [b]) => a - b)
    .map(([, name], i) => {
      const markdown = fs.readFileSync(path.join(paths.pages, name), "utf8");
      return { title: findTitle(markdown) ?? `Page ${i + 1}`, markdown };
    });
  return { name: demo, config: readConfig(demo), pages };
}

export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c]};`);

/** Puts the content in the app's index.html, where src/lib/content.ts reads it, and sets the title the tab shows before the app starts. */
export function renderIndex(html: string, content: DemoContent, extraHead = "") {
  // Escaping < keeps "</script>" in a page's Markdown from ending the element early.
  const json = JSON.stringify(content).replace(/</g, "\\u003c");
  // Replacing with functions, since a replacement string reads the $' and $` in pages' shell examples as patterns.
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(content.config.title)}</title>`)
    .replace("</head>", () => `<script type="application/json" id="demoer-content">${json}</script>${extraHead}</head>`);
}
