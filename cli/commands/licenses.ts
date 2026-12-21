import { Command } from "@commander-js/extra-typings";
import { bundleFiles } from "../lib/embedded";
import { CliError } from "../lib/errors";

export const licenses = new Command("licenses").description("Print the licenses of Demoer and the software in it").action(async () => {
  const file = bundleFiles("app").get("_demoer/licenses.txt");
  if (!file) throw new CliError("The web app has no licenses in it: build it again with bun run build:app in the demoer repository.");
  console.log((await Bun.file(file).text()).trimEnd());
});
