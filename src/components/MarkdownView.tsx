import { CheckIcon, CopyIcon } from "lucide-react";
import { Children, type ComponentPropsWithoutRef, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeExternalLinks from "rehype-external-links";
import remarkGfm from "remark-gfm";
import { remarkAlert } from "remark-github-blockquote-alert";
import { Button } from "~/components/ui/button";
import { assetUrl } from "~/lib/pages";

function CodeBlock({ children, ...props }: ComponentPropsWithoutRef<"pre">) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(pre.current?.textContent ?? "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="group relative">
      <pre ref={pre} {...props}>
        {children}
      </pre>
      <Button
        type="button"
        size="icon"
        variant="secondary"
        onClick={copy}
        aria-label={copied ? "Copied" : "Copy code"}
        title={copied ? "Copied" : "Copy code"}
        className="absolute top-2 right-2 size-7 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
      >
        {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </Button>
    </div>
  );
}

export function MarkdownView({ children }: { children: string }) {
  return (
    <article className="prose prose-sm dark:prose-invert mx-auto max-w-[68ch]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkAlert]}
        rehypePlugins={[[rehypeExternalLinks, { target: "_blank", rel: ["noopener", "noreferrer"] }]]}
        components={{
          pre: CodeBlock,
          // remark-github-blockquote-alert upper-cases the alert type ("TIP"), where GitHub shows "Tip".
          p: ({ node: _node, className, children, ...props }) => (
            <p className={className} {...props}>
              {className === "markdown-alert-title"
                ? Children.map(children, (c) => (typeof c === "string" ? c.charAt(0) + c.slice(1).toLowerCase() : c))
                : children}
            </p>
          ),
          img: ({ src, node: _node, ...props }) => <img src={typeof src === "string" ? assetUrl(src) : src} {...props} />,
        }}
      >
        {children}
      </ReactMarkdown>
    </article>
  );
}
