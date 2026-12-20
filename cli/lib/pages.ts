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

export const pagePath = (dir: string, page: number) => path.join(dir, `${page}.md`);

/** Whether a file directly in pages/ is published at /_demoer/content/<name>: anything but the pages themselves. */
export const isPageAsset = (name: string) => !name.includes("/") && !name.startsWith(".") && !name.endsWith(".md");
