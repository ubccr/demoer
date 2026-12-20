import { spawnSync } from "node:child_process";
import { CliError } from "./errors";
import { root } from "./demos";

/** Runs a program in the repository root with DEMO set, and exits with its status. */
export function runTool(demo: string, [program, ...args]: string[]): never {
  const { status, error } = spawnSync(program, args, { cwd: root, stdio: "inherit", env: { ...process.env, DEMO: demo } });
  if (error) throw new CliError(`Could not start ${program}: ${error.message}`);
  process.exit(status ?? 1);
}
