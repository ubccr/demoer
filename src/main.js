import "./style.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@xterm/xterm/css/xterm.css";
import "basecoat-css/basecoat";
import "basecoat-css/resizable";
import "basecoat-css/tabs";
import { ChevronLeft, ChevronRight, createIcons, RotateCcw } from "lucide";
import { checkSupport } from "unkernel/web";
import config from "../demo/demo.json";
import { setUpPages } from "./pages.js";
import { addTerminalTab, attachTerminal } from "./terminals.js";
import { boot, reset } from "./vm.js";

const $ = (id) => document.getElementById(id);
const started = performance.now();
const seconds = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;

document.title = config.title;
$("title").textContent = config.title;
createIcons({ icons: { ChevronLeft, ChevronRight, RotateCcw } });
setUpSplit();
setUpPages();
const terminals = config.terminals.map((t) => ({ ...t, el: addTerminalTab(t.title) }));

const STATE_TEXT = { off: "Off", busy: "Booting", on: "Running", fault: "Error" };
function setState(state, text) {
  $("state").dataset.state = state;
  $("state-text").textContent = STATE_TEXT[state];
  $("status").textContent = text;
}

const support = await checkSupport();
if (!support.ok) {
  setState("fault", "This browser can't run the machine.");
  showUnsupported(support.problems);
  throw new Error(support.problems.join("\n"));
}

setState("busy", "Booting the kernel…");
const vm = await boot(config.memoryMiB);
const kernelUp = seconds();

// xterm measures the font when it opens, so the web font has to be loaded first.
await document.fonts.load('13px "Geist Mono Variable"');
await Promise.all(terminals.map((t) => attachTerminal(vm, t.el, t)));
setState("on", `Ready in ${seconds()} (kernel ${kernelUp})`);

$("reset").disabled = false;
$("reset").addEventListener("click", async () => {
  if (!confirm("Reset the machine? Every change made in it is discarded and it boots from the image as built.")) return;
  await reset(vm);
  location.reload();
});

function setUpSplit() {
  const separator = document.querySelector('#split > [role="separator"]');
  const saved = localStorage.getItem("demoer-split");
  if (saved) separator.setAttribute("aria-valuenow", saved);
  new MutationObserver(() => localStorage.setItem("demoer-split", separator.getAttribute("aria-valuenow"))).observe(separator, {
    attributeFilter: ["aria-valuenow"],
  });
  const narrow = matchMedia("(max-width: 900px)");
  const orient = () => separator.setAttribute("aria-orientation", narrow.matches ? "horizontal" : "vertical");
  orient();
  narrow.addEventListener("change", orient);
}

function showUnsupported(problems) {
  const box = document.createElement("div");
  box.className = "empty m-auto max-w-md";
  box.innerHTML = `
    <header>
      <h3>This browser can't run the demo</h3>
      <p>The demo runs a Linux machine in the page, which needs WebAssembly JSPI: Chrome or Edge 137, Firefox 153, or Safari 27 and later, on a desktop computer.</p>
    </header>
    <section><p class="text-xs text-muted-foreground"></p></section>`;
  box.querySelector("section p").textContent = problems.join("; ");
  $("workspace").replaceChildren(box);
}
