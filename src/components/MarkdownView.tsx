import type { Element, Root } from "hast";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import nginx from "highlight.js/lib/languages/nginx";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { CheckIcon, CopyIcon, PlayIcon } from "lucide-react";
import { Children, type ComponentPropsWithoutRef, memo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeExternalLinks from "rehype-external-links";
import rehypeHighlight from "rehype-highlight";
import rehypeRaw from "rehype-raw";
import remarkGfm from "remark-gfm";
import { remarkAlert } from "remark-github-blockquote-alert";
import { visit } from "unist-util-visit";
import { Button } from "~/components/ui/button";
import { config } from "~/lib/config";
import { useMachine } from "~/lib/machine";
import { assetUrl } from "~/lib/pages";
import { runCommand, runTarget } from "~/lib/terminals";
import { cn } from "~/lib/utils";

const LANGUAGES = { bash, css, diff, dockerfile, go, ini, javascript, json, nginx, plaintext, python, shell, sql, typescript, xml, yaml };
const RUNNABLE = new Set(["language-bash", "language-sh", "language-shell", "language-zsh"]);

/** Keeps a code block's info string after its language (```bash norun) as a data-meta attribute, which rehype-raw would otherwise drop. */
function rehypeCodeMeta() {
  return (tree: Root) =>
    visit(tree, "element", (node: Element) => {
      const meta = (node.data as { meta?: string } | undefined)?.meta;
      if (node.tagName === "code" && meta) node.properties.dataMeta = meta;
    });
}

function isRunnable(pre?: Element) {
  const code = pre?.children.find((child): child is Element => child.type === "element" && child.tagName === "code");
  const classes = code?.properties.className;
  const meta = String(code?.properties.dataMeta ?? "");
  return Array.isArray(classes) && classes.some((c) => RUNNABLE.has(String(c))) && !/(^|\s)norun(\s|$)/.test(meta);
}

function useFlash(): [boolean, () => void] {
  const [on, setOn] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  return [
    on,
    () => {
      setOn(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setOn(false), 1500);
    },
  ];
}

function CodeBlock({ children, node, className, ...props }: ComponentPropsWithoutRef<"pre"> & { node?: Element }) {
  const pre = useRef<HTMLPreElement>(null);
  const { vm } = useMachine();
  const [copied, flashCopied] = useFlash();
  const [ran, flashRan] = useFlash();
  const target = isRunnable(node) ? runTarget() : undefined;
  const text = () => pre.current?.textContent ?? "";

  return (
    <div className="group relative">
      <pre ref={pre} className={cn(className, target === undefined ? "pointer-coarse:pr-10" : "pr-16 pointer-coarse:pr-18")} {...props}>
        {children}
      </pre>
      {/* A one-line block is 33px tall, so 5px from the top centers the 24px buttons on it, and on the first line of a longer one. */}
      <div className="absolute top-1.25 right-1.25 flex items-center gap-1 pointer-coarse:top-px pointer-coarse:right-px pointer-coarse:gap-0 pointer-coarse:[&>button]:size-8">
        <Button
          type="button"
          size="icon"
          variant="secondary"
          onClick={async () => {
            await navigator.clipboard.writeText(text());
            flashCopied();
          }}
          aria-label={copied ? "Copied" : "Copy code"}
          title={copied ? "Copied" : "Copy code"}
          className="size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        >
          {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
        </Button>
        {target !== undefined && (
          <Button
            type="button"
            size="icon"
            variant="secondary"
            disabled={!vm}
            onClick={() => {
              runCommand(text());
              flashRan();
            }}
            aria-label={ran ? "Ran" : `Run in the ${config.terminals[target].title} tab`}
            title={vm ? `Run in the ${config.terminals[target].title} tab` : "The machine is still booting"}
            className="size-6"
          >
            {ran ? <CheckIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
          </Button>
        )}
      </div>
    </div>
  );
}

// Memoized because parsing and highlighting a page is slow, and the machine's status re-renders the dock several times a second while it waits for the app.
export const MarkdownView = memo(function MarkdownView({ children }: { children: string }) {
  return (
    <article className="prose prose-sm dark:prose-invert mx-auto max-w-[68ch]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkAlert]}
        rehypePlugins={[
          rehypeCodeMeta,
          rehypeRaw,
          [rehypeHighlight, { languages: LANGUAGES, plainText: ["text", "txt", "output"] }],
          [rehypeExternalLinks, { target: "_blank", rel: ["noopener", "noreferrer"] }],
        ]}
        components={{
          pre: CodeBlock,
          // remark-github-blockquote-alert upper-cases the alert type ("TIP"), where GitHub shows "Tip".
          p: ({ node: _node, className, children, ...props }) => (
            <p className={className} {...props}>
              {className === "markdown-alert-title" ? Children.map(children, (c) => (typeof c === "string" ? c.charAt(0) + c.slice(1).toLowerCase() : c)) : children}
            </p>
          ),
          img: ({ src, alt = "", node: _node, ...props }) => <img src={typeof src === "string" ? assetUrl(src) : src} alt={alt} {...props} />,
        }}
      >
        {children}
      </ReactMarkdown>
    </article>
  );
});
