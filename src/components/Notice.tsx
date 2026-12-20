import type { ReactNode } from "react";
import { cn } from "~/lib/utils";

export function Notice({ title, children, action, className }: { title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("grid h-full place-items-center p-6", className)}>
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <div className="space-y-1.5">
          <h2 className="text-sm font-medium">{title}</h2>
          {children && <div className="space-y-1.5 text-sm text-muted-foreground [&_code]:font-mono [&_code]:text-foreground">{children}</div>}
        </div>
        {action}
      </div>
    </div>
  );
}

export function Unsupported({ problems, className }: { problems: string[]; className?: string }) {
  return (
    <Notice title="This browser can't run the demo" className={className}>
      <p>The demo runs a Linux machine in the page, which needs WebAssembly JSPI: Chrome or Edge 137, Firefox 153, or Safari 27 and later, on a desktop computer.</p>
      <p className="text-xs">{problems.join("; ")}</p>
    </Notice>
  );
}

export function MachineFailed({ status, className }: { status: string; className?: string }) {
  return (
    <Notice title="The machine failed to start" className={className}>
      <p>{status}</p>
      <p>Reload the page to try again. If it keeps failing, Reset discards your changes and boots from the image as built.</p>
    </Notice>
  );
}
