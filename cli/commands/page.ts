import { Command } from "@commander-js/extra-typings";
import path from "node:path";
import { demoPaths, resolveDemo } from "../lib/demos";
import { CliError } from "../lib/errors";

function pageNumber(value: string) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new CliError(`${value} is not a page number: give 1 or more.`);
  return n;
}

/** Splits the arguments into the demo and the rest; commander cannot take an optional argument before a required one. */
function withDemo(args: string[], rest: number, usage: string): [string, string[]] {
  if (args.length === rest) return [demoPaths(resolveDemo(undefined)).pages, args];
  if (args.length === rest + 1) return [demoPaths(resolveDemo(args[0])).pages, args.slice(1)];
  throw new CliError(`Usage: demoer page ${usage}`);
}

const add = new Command("add")
  .description("Insert a page, renumbering the pages after it and the #N links to them")
  .usage("[demo] <title> [options]")
  .argument("<arguments...>", "the demo, optional when demos/ holds only one, and the new page's heading")
  .option("--at <n>", "the new page's number (default: after the last page)")
  .action(async (args, { at }) => {
    const [pages, [title]] = withDemo(args, 1, "add [demo] <title> [--at <n>]");
    const { addPage } = await import("../lib/page-edit");
    const page = addPage(pages, title, at === undefined ? undefined : pageNumber(at));
    console.log(`Created ${path.relative(process.cwd(), path.join(pages, `${page}.md`))}.`);
  });

const move = new Command("move")
  .description("Move a page to another position, renumbering the others and the #N links to them")
  .usage("[demo] <from> <to>")
  .argument("<arguments...>", "the demo, optional when demos/ holds only one, the page to move and its new number")
  .action(async (args) => {
    const [pages, [from, to]] = withDemo(args, 2, "move [demo] <from> <to>");
    const { movePage } = await import("../lib/page-edit");
    movePage(pages, pageNumber(from), pageNumber(to));
    console.log(`Moved page ${from} to ${to}.`);
  });

export const page = new Command("page").description("Add or reorder a demo's pages").addCommand(add).addCommand(move);
