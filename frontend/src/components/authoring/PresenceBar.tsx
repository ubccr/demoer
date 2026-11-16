import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { PresencePeer } from "./usePresence"

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2)
  return parts.map((p) => p[0]?.toUpperCase() ?? "").join("") || "?"
}

/** Renders nothing when nobody else is here. */
export function PresenceBar({
  peers,
  selfId,
  label,
}: {
  peers: PresencePeer[]
  selfId: string | undefined
  label?: string
}) {
  const others = peers.filter((p) => p.userId !== selfId)
  if (others.length === 0) return null

  return (
    <div className="flex items-center gap-1.5">
      {label && <span className="text-xs text-muted-foreground">{label}</span>}
      <div className="flex -space-x-1.5">
        {others.slice(0, 4).map((p) => (
          <Tooltip key={p.userId}>
            <TooltipTrigger
              render={
                <span
                  // The server derives the colour from the user id.
                  style={{ backgroundColor: p.color }}
                  className="flex size-6 items-center justify-center rounded-full border-2 border-background text-[10px] font-medium text-white"
                  aria-label={p.name}
                >
                  {initials(p.name)}
                </span>
              }
            />
            <TooltipContent>{p.name} is here</TooltipContent>
          </Tooltip>
        ))}
        {others.length > 4 && (
          <span className="flex size-6 items-center justify-center rounded-full border-2 border-background bg-muted text-[10px] font-medium">
            +{others.length - 4}
          </span>
        )}
      </div>
    </div>
  )
}
