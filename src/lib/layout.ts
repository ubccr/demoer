import { useSyncExternalStore } from "react";
import { normalizeWorkspaceModel, type TabNode, type TabsetNode, type WorkspaceImperativeHandle, type WorkspaceModel, type WorkspaceModelInput, type WorkspaceNode } from "react-resizable-panels";
import { config, demoName } from "~/lib/config";
import { dock } from "~/lib/dock";

export type View = { kind: "guide" } | { kind: "terminal"; index: number } | { kind: "app" };
export type Model = WorkspaceModel<View>;

export const BOTTOM = "bottom";
/** The tabset that holds only the guide in the stacked layout. */
export const TOP = "top";
const STACKED = "stacked";

// The same width as Tailwind's max-md variant, which styles the stacked layout.
export const narrow = matchMedia("(width < 48rem)");

function onNarrowChange(listener: () => void) {
  narrow.addEventListener("change", listener);
  return () => narrow.removeEventListener("change", listener);
}

/** Whether the window is too narrow for panels side by side, so the layout is the guide above everything else. */
export const useStacked = () => useSyncExternalStore(onNarrowChange, () => narrow.matches);

/** Each layout is saved on its own, so turning a phone or narrowing a window leaves the other as it was. */
const storageKey = (stacked: boolean) => `demoer-layout-${demoName}${stacked ? "-stacked" : ""}`;

const tab = (id: string, title: string, data: View): TabNode<View> => ({ id, title, data, disableClose: true });

const tabs: TabNode<View>[] = [
  tab("guide", "Guide", { kind: "guide" }),
  ...config.terminals.map((t, index) => tab(`terminal-${index}`, t.title, { kind: "terminal", index })),
  ...(config.app ? [tab("app", config.app.title, { kind: "app" })] : []),
];

const isLog = (t: TabNode<View>) => t.data.kind === "terminal" && !!config.terminals[t.data.index].readOnly;

/** The guide above one panel with every other tab. Tabs can't be dragged, so the only thing to adjust is the split between the two. */
function stackedModel(): WorkspaceModelInput<View> {
  const [guide, ...rest] = tabs.map((t) => ({ ...t, disableDrag: true }));
  const below = [...rest.filter((t) => !isLog(t)), ...rest.filter(isLog)];
  return {
    version: 1,
    root: {
      type: "split",
      id: STACKED,
      orientation: "vertical",
      children: [
        { type: "tabset", id: TOP, size: 50, disableDrag: true, tabs: [guide], selectedId: guide.id },
        { type: "tabset", id: BOTTOM, disableDrag: true, collapsible: true, tabs: below, selectedId: below[0]?.id },
      ],
    },
  };
}

/** The guide on the left, the shell and app on the right, and read-only terminals (logs) in a collapsible panel below. */
export function defaultModel(): WorkspaceModelInput<View> {
  const [guide, ...rest] = tabs;
  const main = rest.filter((t) => !isLog(t));
  const logs = rest.filter(isLog);
  const sides: WorkspaceModelInput<View>["root"] = {
    type: "split",
    orientation: "horizontal",
    size: 70,
    children: [
      { type: "tabset", id: "left", size: 40, tabs: [guide], selectedId: guide.id },
      { type: "tabset", id: "right", tabs: main, selectedId: main[0]?.id },
    ],
  };
  if (!logs.length) return { version: 1, root: sides };
  return {
    version: 1,
    root: {
      type: "split",
      orientation: "vertical",
      children: [sides, { type: "tabset", id: BOTTOM, size: 30, collapsible: true, keepWhenEmpty: true, tabs: logs, selectedId: logs[0].id }],
    },
  };
}

function tabIds(node: WorkspaceNode<View>): string[] {
  return node.type === "tabset" ? node.tabs.map((t) => t.id) : node.children.flatMap(tabIds);
}

export function findTabset(node: WorkspaceNode<View>, id: string): WorkspaceNode<View> | undefined {
  if (node.id === id) return node;
  return node.type === "split" ? node.children.map((child) => findTabset(child, id)).find(Boolean) : undefined;
}

function findTabsetOf(node: WorkspaceNode<View>, tabId: string): TabsetNode<View> | undefined {
  if (node.type === "tabset") return node.tabs.some((t) => t.id === tabId) ? node : undefined;
  return node.children.map((child) => findTabsetOf(child, tabId)).find(Boolean);
}

/** The layout saved for the window's width, unless it is unreadable or misses a tab the demo has now (its terminals changed since it was saved). */
export function loadModel(): WorkspaceModelInput<View> {
  const stacked = narrow.matches;
  const current = new Map(tabs.map((t) => [t.id, stacked ? { ...t, disableDrag: true } : t]));
  try {
    const saved = normalizeWorkspaceModel<View>(JSON.parse(localStorage.getItem(storageKey(stacked)) ?? "null"), { mapTab: (t) => current.get(t.id) ?? null });
    if (saved) {
      const ids = [saved.root, ...(saved.floating ?? [])].flatMap(tabIds);
      if (tabs.every((t) => ids.includes(t.id))) return saved;
    }
  } catch {}
  return stacked ? stackedModel() : defaultModel();
}

export function saveModel(model: Model) {
  localStorage.setItem(storageKey(model.root.id === STACKED), JSON.stringify(model));
}

/** Shows a tab, opening its panel when that is collapsed. */
export function revealTab(workspace: WorkspaceImperativeHandle<View>, id: string) {
  const tabset = findTabsetOf(workspace.getModel().root, id);
  if (tabset?.collapsed) workspace.expandTabset(tabset.id);
  workspace.selectTab(id);
}

/** Reverses the first side-by-side split on each branch, so left and right trade places with their sizes. */
export function swapSides(model: Model): Model {
  const flip = (node: WorkspaceNode<View>): WorkspaceNode<View> => {
    if (node.type === "tabset") return node;
    if (node.orientation === "horizontal") return { ...node, children: node.children.toReversed() };
    return { ...node, children: node.children.map(flip) };
  };
  return { ...model, root: flip(model.root) };
}

narrow.addEventListener("change", () => dock.current?.setModel(loadModel()));
