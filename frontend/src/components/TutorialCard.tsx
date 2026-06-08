import { Link } from "@tanstack/react-router"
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
      className="group block rounded-lg border border-border bg-card p-6 shadow-sm transition-shadow hover:shadow-md"
    >
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-lg font-semibold text-card-foreground group-hover:text-primary transition-colors">
          {tutorial.title}
        </h2>
        {tutorial.difficulty && (
          <span
            className={cn(
              "shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium capitalize",
              difficultyColor[tutorial.difficulty]
            )}
          >
            {tutorial.difficulty}
          </span>
        )}
      </div>
      <p className="mt-2 text-sm text-muted-foreground line-clamp-2">
        {tutorial.description}
      </p>
      {tutorial.tags && tutorial.tags.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-1.5">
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
    </Link>
  )
}
