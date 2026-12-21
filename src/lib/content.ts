import type { DemoContent } from "./demo-schema";
import { createStore } from "./store";

declare global {
  interface WindowEventMap {
    "demoer:content": CustomEvent<DemoContent>;
  }
}

function read(): DemoContent {
  const text = document.getElementById("demoer-content")?.textContent;
  if (!text) throw new Error("This page has no demo in it: serve it with demoer serve, or build it with demoer build.");
  return JSON.parse(text);
}

const content = createStore(read());

// demoer serve sends this when a page changes, so the guide updates without restarting the machine.
window.addEventListener("demoer:content", (event) => content.set(event.detail));

/** The demo as the page loaded it; its name and config never change without a reload. */
export const initialContent = content.get();

export const useContent = content.use;
