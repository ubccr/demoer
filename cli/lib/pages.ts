import fs from "node:fs";
import path from "node:path";

export interface PageFiles {
  /** Page number to file name, for files named like 3.md. */
  numbered: Map<number, string>;
  /** Markdown files that are not named by a page number. */
  misnamed: string[];
  subfolders: string[];
}

export function readPageFiles(dir: string): PageFiles {
  const files: PageFiles = { numbered: new Map(), misnamed: [], subfolders: [] };
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) files.subfolders.push(entry.name);
    else if (/^[1-9]\d*\.md$/.test(entry.name)) files.numbered.set(Number.parseInt(entry.name, 10), entry.name);
    else if (entry.name.endsWith(".md")) files.misnamed.push(entry.name);
  }
  return files;
}

/** The page count when the pages are numbered 1 to N without gaps, else undefined. */
export function contiguousCount({ numbered }: PageFiles) {
  for (let n = 1; n <= numbered.size; n++) if (!numbered.has(n)) return undefined;
  return numbered.size;
}

export interface Link {
  target: string;
  image: boolean;
  /** 1-based. */
  line: number;
}

const LINK = /(!?)\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const PAGE_LINK = /\]\(\s*#(\d+)\s*\)/g;

/** Calls visit with each line outside fenced code blocks, with inline code spans blanked out so their text is never taken for a link. */
function proseLines(text: string, visit: (masked: string, index: number) => void) {
  let fence: string | undefined;
  text.split("\n").forEach((line, index) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (marker && (!fence || marker.startsWith(fence))) {
      fence = fence ? undefined : marker;
      return;
    }
    if (!fence) visit(line.replace(/(`+)[^`]*?\1/g, (code) => " ".repeat(code.length)), index);
  });
}

export function findLinks(text: string): Link[] {
  const links: Link[] = [];
  proseLines(text, (masked, index) => {
    for (const m of masked.matchAll(LINK)) links.push({ target: m[2], image: m[1] === "!", line: index + 1 });
  });
  return links;
}

/** The first "# " heading outside code blocks; the guide's contents menu takes the first "# " line even inside one. */
export function findTitle(text: string) {
  let title: string | undefined;
  proseLines(text, (masked) => {
    title ??= masked.match(/^# (.+)$/)?.[1].trim();
  });
  return title;
}

/** Rewrites each [text](#N) page link outside code to [text](#renumber(N)). */
export function renumberLinks(text: string, renumber: (page: number) => number) {
  const lines = text.split("\n");
  proseLines(text, (masked, index) => {
    let line = lines[index];
    for (const m of [...masked.matchAll(PAGE_LINK)].reverse()) {
      const start = m.index + m[0].indexOf("#") + 1;
      line = line.slice(0, start) + renumber(Number(m[1])) + line.slice(start + m[1].length);
    }
    lines[index] = line;
  });
  return lines.join("\n");
}

export const pagePath = (dir: string, page: number) => path.join(dir, `${page}.md`);

/** Whether a file directly in pages/ is published beside the pages, at /_demoer/content/<name>. */
export const isPageImage = (name: string) => !name.includes("/") && !name.startsWith(".") && !name.endsWith(".md");
