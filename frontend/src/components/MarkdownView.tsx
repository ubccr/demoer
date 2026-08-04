import { useRef, useState } from "react";
import type { ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkAlert } from "remark-github-blockquote-alert";
import rehypeExternalLinks from "rehype-external-links";
import { Button } from "@/components/ui/button";
import { CopyIcon, CheckIcon } from "lucide-react";

// Fenced code blocks render as <pre><code>…</code></pre>; this wraps the <pre> with
// a hover-revealed copy button that grabs the rendered text straight from the DOM.
function CodeBlock({ children, ...props }: ComponentPropsWithoutRef<"pre">) {
  const preRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    const text = preRef.current?.textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can reject (insecure context / denied permission); ignore.
    }
  }

  return (
    <div className="group relative">
      <pre ref={preRef} {...props}>
        {children}
      </pre>
      <Button
        type="button"
        size="icon"
        variant="secondary"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy code"}
        title={copied ? "Copied" : "Copy code"}
        className="absolute right-2 top-2 size-7 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
      >
        {copied ? (
          <CheckIcon className="size-3.5" />
        ) : (
          <CopyIcon className="size-3.5" />
        )}
      </Button>
    </div>
  );
}

/**
 * True when `src` names a file alongside the tutorial's own pages, rather than
 * somewhere else entirely. Anything carrying a scheme (`http:`, `data:`, and
 * critically `javascript:`) or rooted at `/` or `//` is left untouched — those
 * must keep flowing through react-markdown's own urlTransform, which is what
 * rejects dangerous protocols. Only genuinely relative srcs get rewritten.
 */
function isRelativeAssetSrc(src: string): boolean {
  if (!src) return false;
  if (src.startsWith("/") || src.startsWith("#")) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(src);
}

// Assets are stored flat, keyed by name, so "./x.png" and "x.png" are the same
// asset. A src with an interior slash ("img/x.png") has no matching row and 404s
// — the markdown linter flags those at author time.
function assetUrl(slug: string, src: string): string {
  const name = src.replace(/^\.\//, "");
  return `/api/content/${encodeURIComponent(slug)}/assets/${encodeURIComponent(name)}`;
}

/**
 * Renders tutorial markdown. Used by both the learner's reader and the authoring
 * preview so that what an author sees is exactly what a learner gets.
 *
 * Also used for the bundled security guide, which has no tutorial behind it —
 * hence the optional `slug`. Without one, relative image srcs are left for
 * react-markdown's own urlTransform to handle rather than pointed at an asset
 * route that could not exist. `components` merges over the defaults so a caller
 * can add heading ids or rewrite links without losing the copy button.
 *
 * Note there is deliberately no `rehype-raw` here: raw HTML in a page stays inert
 * text. Do not add it without adding `rehype-sanitize` in the same change —
 * tutorial markdown is author-supplied content rendered on the app's own origin.
 */
export function MarkdownView({
  slug,
  children,
  className = "prose prose-sm dark:prose-invert max-w-none",
  components,
}: {
  slug?: string;
  children: string;
  className?: string;
  components?: Components;
}) {
  return (
    <article className={className}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkAlert]}
        rehypePlugins={[
          // Open external links in a new tab; in-page anchors and
          // footnotes are left as same-tab. rel guards against
          // reverse-tabnabbing / referrer leakage.
          [
            rehypeExternalLinks,
            { target: "_blank", rel: ["noopener", "noreferrer"] },
          ],
        ]}
        components={{
          pre: CodeBlock,
          // Images written as `![](diagram.png)` resolve against the browser's
          // current URL by default, which for /tutorials/<slug> means
          // /tutorials/diagram.png — a path no route serves. Point them at the
          // asset route instead.
          //
          // `node` is react-markdown's hast node; it is destructured out so it
          // never reaches the DOM as an attribute. An empty src means
          // react-markdown's urlTransform rejected the protocol (javascript:,
          // data:) — pass undefined rather than "", which would make the browser
          // re-request the page.
          img: ({ src, node: _node, ...props }) => {
            const resolved =
              slug !== undefined &&
              typeof src === "string" &&
              isRelativeAssetSrc(src)
                ? assetUrl(slug, src)
                : src;
            return <img src={resolved || undefined} {...props} />;
          },
          ...components,
        }}
      >
        {children}
      </ReactMarkdown>
    </article>
  );
}
