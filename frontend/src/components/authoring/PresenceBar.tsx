import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { PresencePeer } from "./usePresence"

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2)
  return parts.map((p) => p[0]?.toUpperCase() ?? "").join("") || "?"
}

/**
 * Avatar stack for the people on a document. Renders nothing when nobody else
 * is here, so the editor chrome stays quiet in the common single-author case.
 */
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
                  // Colour is derived from the user id server-side, so it is
                  // stable across reconnects and consistent between viewers.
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
