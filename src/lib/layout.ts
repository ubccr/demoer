import { normalizeWorkspaceModel, type TabNode, type WorkspaceModel, type WorkspaceModelInput, type WorkspaceNode } from "react-resizable-panels";
import { config, demoName } from "~/lib/config";

export type View = { kind: "guide" } | { kind: "terminal"; index: number } | { kind: "app" };
export type Model = WorkspaceModel<View>;

export const BOTTOM = "bottom";
const STORAGE_KEY = `demoer-layout-${demoName}`;

const tab = (id: string, title: string, data: View): TabNode<View> => ({ id, title, data, disableClose: true });

export const tabs: TabNode<View>[] = [
  tab("guide", "Guide", { kind: "guide" }),
  ...config.terminals.map((t, index) => tab(`terminal-${index}`, t.title, { kind: "terminal", index })),
  ...(config.app ? [tab("app", config.app.title, { kind: "app" })] : []),
];

const isLog = (t: TabNode<View>) => t.data.kind === "terminal" && !!config.terminals[t.data.index].readOnly;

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

/** The saved layout, unless it is unreadable or misses a tab the demo has now (its terminals changed since it was saved). */
export function loadModel(): WorkspaceModelInput<View> {
  const current = new Map(tabs.map((t) => [t.id, t]));
  try {
    const saved = normalizeWorkspaceModel<View>(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null"), { mapTab: (t) => current.get(t.id) ?? null });
    if (saved) {
      const ids = [saved.root, ...(saved.floating ?? [])].flatMap(tabIds);
      if (tabs.every((t) => ids.includes(t.id))) return saved;
    }
  } catch {}
  return defaultModel();
}

export function saveModel(model: Model) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(model));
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
