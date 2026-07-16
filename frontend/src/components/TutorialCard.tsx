import { Link } from "@tanstack/react-router"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import type { TutorialMeta } from "@/types"

const difficultyColor: Record<string, string> = {
  beginner:
    "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
  intermediate:
    "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
  advanced:
    "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400",
}

interface TutorialCardProps {
  tutorial: TutorialMeta
}

export function TutorialCard({ tutorial }: TutorialCardProps) {
  return (
    <Link
      to="/tutorials/$slug"
      params={{ slug: tutorial.slug }}
      className="group flex items-center gap-4 rounded-lg border border-border bg-card px-5 py-4 shadow-sm transition-colors hover:bg-muted/40"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2.5">
          <h2 className="truncate font-semibold text-card-foreground group-hover:text-primary transition-colors">
            {tutorial.title}
          </h2>
          {tutorial.difficulty && (
            <span
              className={cn(
                "shrink-0 rounded-full px-2 py-0.5 text-xs font-medium capitalize",
                difficultyColor[tutorial.difficulty]
              )}
            >
              {tutorial.difficulty}
            </span>
          )}
        </div>
        {tutorial.description && (
          <p className="mt-1 truncate text-sm text-muted-foreground">
            {tutorial.description}
          </p>
        )}
        {tutorial.tags && tutorial.tags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {tutorial.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-md bg-secondary px-2 py-0.5 text-xs text-secondary-foreground"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>
      <ChevronRightIcon className="size-5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
    </Link>
  )
}
