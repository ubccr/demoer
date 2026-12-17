import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

const workspace = document.getElementById("workspace");
const tablist = workspace.querySelector('[role="tablist"]');

/** Appends a tab and its panel to the workspace; the first tab added starts selected. */
export function addTab(title, panel) {
  const n = tablist.children.length + 1;
  const tab = document.createElement("button");
  tab.type = "button";
  tab.role = "tab";
  tab.id = `tab-${n}`;
  tab.textContent = title;
  tab.setAttribute("aria-controls", `panel-${n}`);
  tab.setAttribute("aria-selected", String(n === 1));
  tablist.append(tab);
  panel.role = "tabpanel";
  panel.id = `panel-${n}`;
  panel.hidden = n !== 1;
  panel.setAttribute("aria-labelledby", tab.id);
  workspace.append(panel);
  return panel;
}

export function addTerminalTab(title) {
  const panel = document.createElement("div");
  panel.className = "term-panel";
  addTab(title, panel);
  return panel.appendChild(document.createElement("div"));
}

/** Opens an xterm in el wired to a process in the guest: the login shell, or command as [program, ...args]. */
export async function attachTerminal(vm, el, { command = [], readOnly = false } = {}) {
  const term = new Terminal({
    fontFamily: '"Geist Mono Variable", ui-monospace, monospace',
    fontSize: 13,
    lineHeight: 1.2,
    cursorBlink: !readOnly,
    disableStdin: readOnly,
    theme: { background: "#09090b", foreground: "#e4e4e7", cursor: "#e4e4e7", selectionBackground: "#3f3f46", scrollbarSliderBackground: "#27272a99" },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  // A hidden tab has no size, and fitting it then would shrink the terminal to its minimum.
  new ResizeObserver(() => el.clientWidth && fit.fit()).observe(el);
  if (el.clientWidth) fit.fit();
  const [program, ...args] = command;
  const proc = await vm.spawn(program, args, { cols: term.cols, rows: term.rows });
  proc.output.pipeTo(new WritableStream({ write: (b) => term.write(b) })).catch(() => {});
  if (!readOnly) term.onData((d) => proc.write(d));
  term.onResize(({ cols, rows }) => proc.resize(cols, rows));
  return term;
}
