import { Command, InvalidArgumentError } from "@commander-js/extra-typings";
import path from "node:path";
import { demoPaths, resolveDemo } from "../lib/demos";
import { addPage, movePage } from "../lib/page-edit";

function pageNumber(value: string) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError("Give a page number, 1 or more.");
  return n;
}

const add = new Command("add")
  .description("Insert a page, renumbering the pages after it and the #N links to them")
  .argument("<demo>", "the demo")
  .argument("<title>", "the new page's heading")
  .option("--at <n>", "the new page's number (default: after the last page)", pageNumber)
  .action((name, title, { at }) => {
    const pages = demoPaths(resolveDemo(name)).pages;
    const page = addPage(pages, title, at);
    console.log(`Created ${path.relative(process.cwd(), path.join(pages, `${page}.md`))}.`);
  });

const move = new Command("move")
  .description("Move a page to another position, renumbering the others and the #N links to them")
  .argument("<demo>", "the demo")
  .argument("<from>", "the page to move", pageNumber)
  .argument("<to>", "its new number", pageNumber)
  .action((name, from, to) => {
    movePage(demoPaths(resolveDemo(name)).pages, from, to);
    console.log(`Moved page ${from} to ${to}.`);
  });

export const page = new Command("page").description("Add or reorder a demo's pages").addCommand(add).addCommand(move);
