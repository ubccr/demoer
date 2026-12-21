import fs from "node:fs";
import { MACHINE_NEEDS } from "../../src/lib/support";
import { escapeHtml } from "./content";
import { indexMarkdown, listDemos, readConfig } from "./demos";
import { findTitle } from "./markdown";

/** The page linking to every demo, at urlTemplate with {name} replaced, or by default at <name>.<the page's host>. */
export function renderIndexPage(urlTemplate?: string) {
  const file = indexMarkdown();
  const markdown = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "# Demos\n";
  const items = listDemos().map((name) => {
    const { title, description } = readConfig(name);
    // The page's host is only known in the browser, where the script at the end of the page turns data-demo into a link.
    const target = urlTemplate ? `href="${escapeHtml(urlTemplate.replaceAll("{name}", name))}"` : `data-demo="${escapeHtml(name)}"`;
    return `<li><a ${target}><span class="title">${escapeHtml(title)}</span>${description ? `<span class="description">${escapeHtml(description)}</span>` : ""}</a></li>`;
  });

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${escapeHtml(findTitle(markdown) ?? "Demos")}</title>
    <style>
      :root { --bg: #fff; --fg: #0a0a0a; --muted: #737373; --border: #e5e5e5; --hover: #f5f5f5; --warn-bg: #fffbeb; --warn-border: #fcd34d; }
      @media (prefers-color-scheme: dark) { :root { --bg: #0a0a0a; --fg: #fafafa; --muted: #a3a3a3; --border: #ffffff1a; --hover: #ffffff0d; --warn-bg: #451a031a; --warn-border: #b4530980; } }
      * { box-sizing: border-box; }
      body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.6 system-ui, sans-serif; }
      main { max-width: 42rem; margin: 0 auto; padding: 12vh 1.5rem 4rem; }
      .intro { color: var(--muted); }
      .intro a { color: inherit; }
      .intro h1 { margin: 0 0 0.5rem; color: var(--fg); font-size: 1.75rem; font-weight: 600; letter-spacing: -0.02em; }
      .notice { margin: 1.5rem 0 0; padding: 0.75rem 1rem; border: 1px solid var(--warn-border); border-radius: 0.625rem; background: var(--warn-bg); font-size: 0.875rem; }
      .demos { list-style: none; margin: 2rem 0 0; padding: 0; display: grid; gap: 0.75rem; }
      .demos a { display: block; padding: 1rem 1.25rem; border: 1px solid var(--border); border-radius: 0.625rem; color: inherit; text-decoration: none; transition: background 0.15s; }
      .demos a:hover, .demos a:focus-visible { background: var(--hover); }
      .title { display: block; font-weight: 600; }
      .title::after { content: " →" / ""; color: var(--muted); }
      .description { display: block; margin-top: 0.125rem; color: var(--muted); font-size: 0.875rem; }
    </style>
  </head>
  <body>
    <main>
      <div class="intro">
${Bun.markdown.html(markdown, { autolinks: true })}
      </div>
      <p class="notice" hidden>This browser can't run the demos. Each one runs a Linux machine in the page, which needs ${MACHINE_NEEDS}.</p>
      <ul class="demos">
        ${items.join("\n        ")}
      </ul>
    </main>
    <script>
      for (const link of document.querySelectorAll("a[data-demo]")) link.href = "//" + link.dataset.demo + "." + location.host;
      if (!window.WebAssembly || !WebAssembly.promising) document.querySelector(".notice").hidden = false;
    </script>
  </body>
</html>
`;
}
