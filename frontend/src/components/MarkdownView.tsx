import { useRef, useState } from "react";
import type { ComponentPropsWithoutRef } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkAlert } from "remark-github-blockquote-alert";
import rehypeExternalLinks from "rehype-external-links";
import { Button } from "@/components/ui/button";
import { CopyIcon, CheckIcon } from "lucide-react";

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

/** Anything with a scheme or rooted at `/` is left to react-markdown's urlTransform, which is what rejects dangerous protocols. */
function isRelativeAssetSrc(src: string): boolean {
  if (!src) return false;
  if (src.startsWith("/") || src.startsWith("#")) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(src);
}

// Assets are stored flat by name, so "./x.png" and "x.png" are the same asset; "img/x.png" has no row and 404s.
function assetUrl(slug: string, src: string): string {
  const name = src.replace(/^\.\//, "");
  return `/api/content/${encodeURIComponent(slug)}/assets/${encodeURIComponent(name)}`;
}

/** `slug` is optional for the bundled security guide, which has no asset route. No `rehype-raw` on purpose: do not add it without `rehype-sanitize`, since author-supplied markdown renders on the app's origin. */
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
          // rel guards against reverse tabnabbing.
          [
            rehypeExternalLinks,
            { target: "_blank", rel: ["noopener", "noreferrer"] },
          ],
        ]}
        components={{
          pre: CodeBlock,
          // Relative images would resolve against /tutorials/, which serves nothing, so point them at the asset route. An empty src means urlTransform rejected the protocol: pass undefined, because "" makes the browser re-request the page.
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
