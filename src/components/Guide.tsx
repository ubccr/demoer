import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { MarkdownView } from "~/components/MarkdownView";
import { Button } from "~/components/ui/button";
import { pages } from "~/lib/pages";

function usePageNumber() {
  const hash = useSyncExternalStore(
    (listener) => {
      addEventListener("hashchange", listener);
      return () => removeEventListener("hashchange", listener);
    },
    () => location.hash,
  );
  return Math.min(Math.max(Number.parseInt(hash.slice(1), 10) || 1, 1), pages.length);
}

export function Guide() {
  const page = usePageNumber();
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [page]);

  return (
    <section className="grid h-full grid-rows-[minmax(0,1fr)_auto]">
      <div ref={scroller} className="overflow-y-auto px-6 py-6">
        <MarkdownView>{pages[page - 1] ?? ""}</MarkdownView>
      </div>
      <nav className="flex items-center justify-between gap-2 border-t px-3 py-2">
        <Button variant="ghost" size="sm" disabled={page === 1} onClick={() => (location.hash = String(page - 1))}>
          <ChevronLeftIcon />
          Previous
        </Button>
        <span className="text-sm text-muted-foreground tabular-nums">
          {page} of {pages.length}
        </span>
        <Button variant="ghost" size="sm" disabled={page === pages.length} onClick={() => (location.hash = String(page + 1))}>
          Next
          <ChevronRightIcon />
        </Button>
      </nav>
    </section>
  );
}
