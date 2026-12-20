import { useSyncExternalStore } from "react";
import type { DemoContent } from "./demo-schema";

function read(): DemoContent {
  const text = document.getElementById("demoer-content")?.textContent;
  if (!text) throw new Error("This page has no demo in it: serve it with demoer serve, or build it with demoer build.");
  return JSON.parse(text);
}

let current = read();
const listeners = new Set<() => void>();

// demoer serve sends this when a page changes, so the guide updates without restarting the machine.
addEventListener("demoer:content", (event) => {
  current = (event as CustomEvent<DemoContent>).detail;
  for (const listener of listeners) listener();
});

/** The demo as the page loaded it; its name and config never change without a reload. */
export const initialContent = current;

export function useContent() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
