import { GlobeIcon, SquareTerminalIcon } from "lucide-react";
import { Preview } from "~/components/Preview";
import { TerminalView } from "~/components/TerminalView";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { config } from "~/lib/config";
import { useMachine } from "~/lib/machine";

export function Workspace() {
  const { vm } = useMachine();

  return (
    <Tabs defaultValue="0" className="h-full gap-0">
      <TabsList variant="line" className="w-full justify-start border-b px-2">
        {config.terminals.map((t, i) => (
          <TabsTrigger key={t.title} value={String(i)} className="flex-none px-2">
            <SquareTerminalIcon />
            {t.title}
          </TabsTrigger>
        ))}
        {config.app && (
          <TabsTrigger value="app" className="flex-none px-2">
            <GlobeIcon />
            {config.app.title}
          </TabsTrigger>
        )}
      </TabsList>
      {config.terminals.map((t, i) => (
        <TabsContent key={t.title} value={String(i)} keepMounted className="min-h-0 bg-[#09090b]">
          {vm && <TerminalView vm={vm} command={t.command} readOnly={t.readOnly} />}
        </TabsContent>
      ))}
      {config.app && (
        <TabsContent value="app" keepMounted className="min-h-0">
          <Preview app={config.app} />
        </TabsContent>
      )}
    </Tabs>
  );
}
