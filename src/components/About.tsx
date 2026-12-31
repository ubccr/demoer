import { CircleHelpIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Mark } from "~/components/Mark";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "~/components/ui/dialog";
import { config } from "~/lib/config";
import { useStacked } from "~/lib/layout";

export function About() {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="ghost" size="icon-sm" aria-label="About Demoer" title="About Demoer" />}>
        <CircleHelpIcon />
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>About Demoer</DialogTitle>
          <DialogDescription>This demo runs in your browser. Nothing is installed on your computer.</DialogDescription>
        </DialogHeader>
        <Inside />
        <dl className="grid gap-x-4 sm:grid-cols-[6.5rem_1fr] sm:gap-y-2">
          <Fact term="Your changes">Saved in this browser. Reset discards them.</Fact>
          <Fact term="Network">The machine can't reach the internet.</Fact>
          <Fact term="Speed">Slower than usual, since its processor is emulated.</Fact>
          <Fact term="Panels">{useStacked() ? "Drag the bar above the tabs to resize them." : "Drag tabs to move them. Layout puts them back."}</Fact>
        </dl>
        <footer className="-mx-4 -mb-4 flex items-center gap-2 border-t bg-muted/50 p-4">
          <Mark className="size-5 shrink-0" />
          <p className="font-medium">Made with Demoer</p>
          <div className="ms-auto flex gap-4">
            <Link href="https://github.com/ubccr/demoer">Source</Link>
            <Link href="/_demoer/licenses.txt">Licenses</Link>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

function Inside() {
  const tabs = [...config.terminals, ...(config.app ? [config.app] : [])].map(({ title }) => title);
  return (
    <div className="rounded-xl border p-3">
      <Layer name="This browser tab">Shows the guide, and boots the machine when it opens.</Layer>
      <div className="mt-3 rounded-lg border bg-muted/50 p-3">
        <Layer name="Linux">
          The real kernel, compiled to WebAssembly by <Link href="https://github.com/pithings/unkernel">unkernel</Link>.
        </Layer>
        <div className="mt-3 rounded-md bg-primary p-3 text-primary-foreground">
          <Layer name="Debian">{tabs.length > 0 && `Runs what you see in ${new Intl.ListFormat("en").format(tabs)}.`}</Layer>
        </div>
      </div>
    </div>
  );
}

function Layer({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <p className="font-medium">{name}</p>
      <p className="opacity-75">{children}</p>
    </>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="font-medium">{term}</dt>
      <dd className="text-muted-foreground max-sm:mb-2">{children}</dd>
    </>
  );
}

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-4">
      {children}
    </a>
  );
}
