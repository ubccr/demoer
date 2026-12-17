import { Check, Copy, createElement } from "lucide";
import { Marked } from "marked";
import markedAlert from "marked-alert";

const sources = import.meta.glob("/demo/pages/*.md", { eager: true, query: "?raw", import: "default" });
const assets = import.meta.glob(["/demo/pages/*", "!/demo/pages/*.md"], { eager: true, query: "?url", import: "default" });
const number = (path) => Number.parseInt(path.split("/").pop(), 10);
const pages = Object.keys(sources)
  .sort((a, b) => number(a) - number(b))
  .map((path) => sources[path]);

const marked = new Marked(markedAlert(), {
  walkTokens(token) {
    if (token.type === "image") token.href = assets[`/demo/pages/${token.href.replace(/^\.\//, "")}`] ?? token.href;
  },
});

export function setUpPages() {
  const article = document.getElementById("page");
  const prev = document.getElementById("prev");
  const next = document.getElementById("next");
  const count = document.getElementById("page-count");
  const current = () => Math.min(Math.max(Number.parseInt(location.hash.slice(1), 10) || 1, 1), pages.length);

  const show = () => {
    const n = current();
    article.innerHTML = marked.parse(pages[n - 1] ?? "");
    for (const a of article.querySelectorAll('a[href^="http"]')) {
      a.target = "_blank";
      a.rel = "noreferrer";
    }
    for (const pre of article.querySelectorAll("pre")) pre.append(copyButton(pre));
    prev.disabled = n === 1;
    next.disabled = n === pages.length;
    count.textContent = `${n} of ${pages.length}`;
    document.getElementById("guide").scrollTop = 0;
  };

  prev.addEventListener("click", () => (location.hash = current() - 1));
  next.addEventListener("click", () => (location.hash = current() + 1));
  addEventListener("hashchange", show);
  show();
}

function copyButton(pre) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy btn";
  button.dataset.variant = "ghost";
  button.dataset.size = "icon-xs";
  button.ariaLabel = "Copy";
  button.append(createElement(Copy));
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(pre.querySelector("code")?.textContent ?? pre.textContent);
    button.replaceChildren(createElement(Check));
    setTimeout(() => button.replaceChildren(createElement(Copy)), 1500);
  });
  return button;
}
