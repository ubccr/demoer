import { createFileRoute, redirect } from "@tanstack/react-router"
import { TutorialCard } from "@/components/TutorialCard"
import { apiFetch } from "@/lib/api"
import { fetchSession } from "@/lib/auth"
import type { TutorialMeta } from "@/types"

export const Route = createFileRoute("/tutorials/")({
  beforeLoad: async () => {
    const session = await fetchSession()
    if (!session?.user) throw redirect({ to: "/login" })
  },
  loader: (): Promise<TutorialMeta[]> => apiFetch<TutorialMeta[]>("/tutorials"),
  component: Tutorials,
  errorComponent: () => (
    <div className="flex h-screen items-center justify-center">
      <p className="text-center text-destructive">Failed to load tutorials</p>
    </div>
  ),
})

function Tutorials() {
  const tutorials = Route.useLoaderData() as TutorialMeta[]

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-4xl px-6 py-10">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight">Tutorials</h1>
          <p className="text-sm text-muted-foreground">Pick a tutorial to get started.</p>
        </div>
        {tutorials.length === 0 && (
          <p className="text-center text-muted-foreground">
            No tutorials found.
          </p>
        )}
        {tutorials.length > 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            {tutorials.map((tutorial) => (
              <TutorialCard key={tutorial.slug} tutorial={tutorial} />
            ))}
          </div>
        )}
      </main>
    </div>
  )
}
