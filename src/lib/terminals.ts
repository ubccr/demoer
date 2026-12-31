import { config } from "./config";
import { dock } from "./dock";
import { revealTab } from "./layout";

interface TerminalHandle {
  run(command: string): void;
}

const handles = new Map<number, TerminalHandle>();
/** Commands for terminals whose tab has not mounted yet, run once it registers. */
const queued = new Map<number, string>();
let focused: number | undefined;

export function registerTerminal(index: number, handle: TerminalHandle) {
  handles.set(index, handle);
  const command = queued.get(index);
  queued.delete(index);
  if (command !== undefined) handle.run(command);
  return () => void (handles.get(index) === handle && handles.delete(index));
}

export function noteFocus(index: number) {
  if (!config.terminals[index].readOnly) focused = index;
}

/** The terminal a guide's Run button types into: the interactive one the visitor used last, else the first. */
export function runTarget(): number | undefined {
  if (focused !== undefined) return focused;
  const first = config.terminals.findIndex((t) => !t.readOnly);
  return first < 0 ? undefined : first;
}

export function runCommand(command: string) {
  const index = runTarget();
  if (index === undefined) return;
  if (dock.current) revealTab(dock.current, `terminal-${index}`);
  const handle = handles.get(index);
  if (handle) handle.run(command);
  else queued.set(index, command);
}
