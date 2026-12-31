import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsUpDownIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { MarkdownView } from "~/components/MarkdownView";
import { Button } from "~/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "~/components/ui/dropdown-menu";
import { useContent } from "~/lib/content";

function usePageNumber(count: number) {
  const hash = useSyncExternalStore(
    (listener) => {
      addEventListener("hashchange", listener);
      return () => removeEventListener("hashchange", listener);
    },
    () => location.hash,
  );
  return Math.min(Math.max(Number.parseInt(hash.slice(1), 10) || 1, 1), count);
}

export function Guide() {
  const { pages } = useContent();
  const page = usePageNumber(pages.length);

  return (
    <section className="grid h-full grid-rows-[minmax(0,1fr)_auto]">
      {/* Keyed by the page, so each page gets a new element and starts scrolled to its top. */}
      <div key={page} className="overflow-y-auto px-6 py-6 max-md:px-4 max-md:py-4">
        <MarkdownView>{pages[page - 1]?.markdown ?? ""}</MarkdownView>
      </div>
      <nav className="flex items-center justify-between gap-2 border-t px-3 py-2 max-md:px-1 max-md:py-1 pointer-coarse:[&>button]:h-9">
        <Button variant="ghost" size="sm" disabled={page === 1} onClick={() => (location.hash = String(page - 1))}>
          <ChevronLeftIcon />
          Previous
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground tabular-nums" aria-label="Contents" />}>
            {page} of {pages.length}
            <ChevronsUpDownIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="center" className="w-72">
            <DropdownMenuGroup>
              {pages.map(({ title }, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a page is known by its number, which is its place in the list.
                <DropdownMenuItem key={i} onClick={() => (location.hash = String(i + 1))}>
                  <span className="w-4 text-end text-muted-foreground tabular-nums">{i + 1}</span>
                  <span className="flex-1 truncate">{title}</span>
                  {i + 1 === page && <CheckIcon />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="ghost" size="sm" disabled={page === pages.length} onClick={() => (location.hash = String(page + 1))}>
          Next
          <ChevronRightIcon />
        </Button>
      </nav>
    </section>
  );
}
