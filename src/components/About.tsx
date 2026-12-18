import { CircleHelpIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "~/components/ui/dialog";
import { config } from "~/lib/config";

export function About() {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="ghost" size="icon-sm" aria-label="About this demo" title="About this demo" />}>
        <CircleHelpIcon />
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>This demo runs in your browser</DialogTitle>
          <DialogDescription>Nothing is installed on your computer, and no server runs the machine for you.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm leading-relaxed">
          <p>
            The machine beside the guide is real Linux. The kernel is compiled to WebAssembly by{" "}
            <a href="https://github.com/pithings/unkernel" target="_blank" rel="noreferrer" className="font-medium underline underline-offset-4">
              unkernel
            </a>{" "}
            and boots in this tab with Debian, whose arm64 programs run on a CPU emulated inside the kernel. The page fetches the disk image in pieces as the
            machine reads it.
          </p>
          <ul className="list-disc space-y-1.5 ps-5 marker:text-muted-foreground">
            <li>Your changes are kept in this browser, so a reload picks up where you left off. Reset discards them.</li>
            {config.app && <li>The {config.app.title} tab is served from inside the machine, through a service worker.</li>}
            <li>The machine can't reach the internet.</li>
            <li>Drag tabs to rearrange the panels. The Layout menu puts them back.</li>
          </ul>
          <p className="text-muted-foreground">
            Demoer builds tutorials like this one from a disk image, Markdown pages and a config file, and publishes them as static files.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
