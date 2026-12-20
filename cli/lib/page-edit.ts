import fs from "node:fs";
import path from "node:path";
import { CliError } from "./errors";
import { renumberLinks } from "./markdown";
import { contiguousCount, pagePath, readPageFiles } from "./pages";

function pageCount(dir: string) {
  const count = contiguousCount(readPageFiles(dir));
  if (count === undefined) throw new CliError(`The pages in ${dir} are not numbered 1 to N without gaps; run demoer check to see which are missing.`);
  return count;
}

function requirePage(page: number, count: number, what: string) {
  if (page < 1 || page > count) throw new CliError(`${what} must be from 1 to ${count}.`);
}

/** Inserts a page with the given heading at position at (default: last); returns its number. */
export function addPage(dir: string, title: string, at?: number) {
  const count = pageCount(dir);
  const page = at ?? count + 1;
  requirePage(page, count + 1, "--at");
  renumber(dir, count, (n) => (n >= page ? n + 1 : n));
  fs.writeFileSync(pagePath(dir, page), `# ${title}\n\n`);
  return page;
}

export function movePage(dir: string, from: number, to: number) {
  const count = pageCount(dir);
  requirePage(from, count, "The page to move");
  requirePage(to, count, "The new position");
  renumber(dir, count, (n) => {
    if (n === from) return to;
    if (from < to && n > from && n <= to) return n - 1;
    if (to < from && n >= to && n < from) return n + 1;
    return n;
  });
}

/** Moves page n to renumber(n) for every page, and rewrites #N links in all of them to follow; links past the last page are left alone. */
function renumber(dir: string, count: number, renumber: (n: number) => number) {
  const moving: number[] = [];
  for (let n = 1; n <= count; n++) {
    const file = pagePath(dir, n);
    const text = fs.readFileSync(file, "utf8");
    const edited = renumberLinks(text, (link) => (link <= count ? renumber(link) : link));
    if (edited !== text) fs.writeFileSync(file, edited);
    if (renumber(n) !== n) moving.push(n);
  }
  // Two passes, since a page's new name can be another page's current one.
  for (const n of moving) fs.renameSync(pagePath(dir, n), path.join(dir, `.moving-${n}.md`));
  for (const n of moving) fs.renameSync(path.join(dir, `.moving-${n}.md`), pagePath(dir, renumber(n)));
}
