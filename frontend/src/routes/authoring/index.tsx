import { useState } from "react"
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"
import { ApiError, apiFetch } from "@/lib/api"
import { fetchSession, canTeach } from "@/lib/auth"
import type { AuthoringLibrary, AuthoringSummary } from "@/types"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  PlusIcon,
  FileTextIcon,
  ImageIcon,
  HardDriveIcon,
  DownloadIcon,
  AlertTriangleIcon,
} from "lucide-react"

export const Route = createFileRoute("/authoring/")({
  beforeLoad: async () => {
    const session = await fetchSession()
    if (!session?.user) throw redirect({ to: "/login" })
    if (!canTeach(session.user)) throw redirect({ to: "/" })
  },
  // Annotated rather than inferred: the component below reads Route.useLoaderData(),
  // which makes the inference circular and silently degrades it to `any`.
  loader: async (): Promise<AuthoringLibrary> =>
    apiFetch<AuthoringLibrary>("/authoring/tutorials"),
  component: AuthoringLibraryPage,
})

// A slug becomes a directory name and a URL segment, so it is normalised as the
// author types rather than rejected after the fact.
function slugify(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
}

function AuthoringLibraryPage() {
  // The state type is pinned explicitly: Route.useLoaderData() does not carry the
  // loader's return type through to here, and everything below reads `data`.
  const [data, setData] = useState<AuthoringLibrary>(Route.useLoaderData())
  const [open, setOpen] = useState(false)
  const navigate = useNavigate()

  const refresh = () =>
    apiFetch<AuthoringLibrary>("/authoring/tutorials").then(setData).catch(() => {})

  const importFromDisk = async (slug: string) => {
    try {
      await apiFetch(`/authoring/tutorials/${slug}/import`, { method: "POST" })
      toast.success(`Imported ${slug}`)
      await refresh()
      navigate({ to: "/authoring/$slug", params: { slug } })
    } catch (err) {
      toast.error(err instanceof ApiError ? (err.serverMessage ?? "Could not import") : "Could not import")
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-4xl px-6 py-8">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Tutorials</h1>
            <p className="text-sm text-muted-foreground">
              Write tutorial pages and settings. Publish when they are ready for learners.
            </p>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger
              render={
                <Button>
                  <PlusIcon className="size-4" />
                  New tutorial
                </Button>
              }
            />
            <NewTutorialDialog
              onCreated={(slug) => {
                setOpen(false)
                navigate({ to: "/authoring/$slug", params: { slug } })
              }}
            />
          </Dialog>
        </div>

        {data.tutorials.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            No tutorials yet. Create your first one.
          </p>
        ) : (
          <div className="grid gap-3">
            {data.tutorials.map((t) => (
              <TutorialRow key={t.slug} t={t} onImport={() => importFromDisk(t.slug)} />
            ))}
          </div>
        )}

        <p className="mt-8 text-xs text-muted-foreground">
          Content directory: <span className="font-mono">{data.contentDir}</span>
        </p>
      </main>
    </div>
  )
}

function TutorialRow({ t, onImport }: { t: AuthoringSummary; onImport: () => void }) {
  const body = (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <span className="truncate font-medium">{t.title}</span>
        {t.status === "published" && <Badge variant="default">Published</Badge>}
        {t.status === "draft" && <Badge variant="outline">Draft</Badge>}
        {t.status === "disk" && (
          <Badge variant="secondary">
            <HardDriveIcon className="size-3" />
            On disk
          </Badge>
        )}
        {t.mirrorError && (
          <Badge variant="destructive">
            <AlertTriangleIcon className="size-3" />
            Not saved to disk
          </Badge>
        )}
      </div>
      <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
        <span className="font-mono">{t.slug}</span>
        {t.status !== "disk" && (
          <>
            <span className="flex items-center gap-1">
              <FileTextIcon className="size-3" />
              {t.pageCount} page{t.pageCount === 1 ? "" : "s"}
            </span>
            {t.assetCount > 0 && (
              <span className="flex items-center gap-1">
                <ImageIcon className="size-3" />
                {t.assetCount}
              </span>
            )}
          </>
        )}
        {t.difficulty && <span>{t.difficulty}</span>}
      </div>
    </div>
  )

  return (
    <Card className="transition-colors hover:bg-muted/40">
      <CardContent className="flex items-center justify-between gap-4 py-4">
        {t.editable ? (
          <Link to="/authoring/$slug" params={{ slug: t.slug }} className="min-w-0 flex-1">
            {body}
          </Link>
        ) : (
          body
        )}
        {!t.editable && (
          <Button variant="secondary" size="sm" onClick={onImport} className="shrink-0">
            <DownloadIcon className="size-4" />
            Import into editor
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

function NewTutorialDialog({ onCreated }: { onCreated: (slug: string) => void }) {
  const [title, setTitle] = useState("")
  const [slug, setSlug] = useState("")
  // Track whether the author has taken over the slug, so typing a title stops
  // overwriting a deliberate choice.
  const [slugTouched, setSlugTouched] = useState(false)
  const [busy, setBusy] = useState(false)

  const effectiveSlug = slugTouched ? slug : slugify(title)

  const create = async () => {
    if (!title.trim()) {
      toast.error("Give the tutorial a title")
      return
    }
    if (!effectiveSlug) {
      toast.error("Give the tutorial a name for its URL")
      return
    }
    setBusy(true)
    try {
      await apiFetch("/authoring/tutorials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: effectiveSlug, title: title.trim() }),
      })
      toast.success("Tutorial created")
      onCreated(effectiveSlug)
    } catch (err) {
      toast.error(
        err instanceof ApiError ? (err.serverMessage ?? "Could not create tutorial") : "Could not create tutorial",
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>New tutorial</DialogTitle>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="t-title">Title</Label>
          <Input
            id="t-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Introduction to the shell"
            autoFocus
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="t-slug">URL name</Label>
          <Input
            id="t-slug"
            value={effectiveSlug}
            onChange={(e) => {
              setSlugTouched(true)
              setSlug(slugify(e.target.value))
            }}
            placeholder="intro-to-the-shell"
            className="font-mono"
          />
          <p className="text-xs text-muted-foreground">
            Used in the address and as the folder name. It cannot be changed later.
          </p>
        </div>
      </div>
      <DialogFooter>
        <Button onClick={create} disabled={busy} className="w-full">
          {busy ? "Creating…" : "Create tutorial"}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
