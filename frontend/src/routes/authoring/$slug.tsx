import { useCallback, useEffect, useState } from "react"
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router"
import { z } from "zod"
import { toast } from "sonner"
import { ApiError, apiFetch } from "@/lib/api"
import { fetchSession, canTeach, authClient } from "@/lib/auth"
import type { AuthoringDetail, Capabilities, MeResponse } from "@/types"
import { PageEditor } from "@/components/authoring/PageEditor"
import { ConfigForm } from "@/components/authoring/ConfigForm"
import { AssetPanel } from "@/components/authoring/AssetPanel"
import { PresenceBar } from "@/components/authoring/PresenceBar"
import { ComposeTab } from "@/components/authoring/ComposeTab"
import { HistoryTab } from "@/components/authoring/HistoryTab"
import { ConflictDialog } from "@/components/authoring/ConflictDialog"
import { usePageDrafts } from "@/components/authoring/usePageDrafts"
import { DocsDialog } from "@/components/authoring/DocsDialog"
import { usePresence } from "@/components/authoring/usePresence"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu"
import {
  ChevronLeftIcon,
  PlusIcon,
  MoreVerticalIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  Trash2Icon,
  AlertTriangleIcon,
  ExternalLinkIcon,
  CircleQuestionMarkIcon,
} from "lucide-react"

const searchSchema = z.object({
  tab: z.enum(["pages", "images", "compose", "history", "details"]).catch("pages"),
  doc: z.string().optional().catch(undefined),
})

// Annotated on every navigate() updater below: a relative `to: "."` does not
// resolve the route's search type, leaving the callback parameter implicitly any.
type Search = z.infer<typeof searchSchema>

export const Route = createFileRoute("/authoring/$slug")({
  validateSearch: searchSchema,
  beforeLoad: async () => {
    const session = await fetchSession()
    if (!session?.user) throw redirect({ to: "/login" })
    if (!canTeach(session.user)) throw redirect({ to: "/" })
  },
  // Annotated rather than inferred: the component below reads Route.useLoaderData(),
  // which makes the inference circular and silently degrades it to `any`.
  loader: async ({ params }): Promise<AuthoringDetail> =>
    apiFetch<AuthoringDetail>(`/authoring/tutorials/${params.slug}`),
  component: AuthoringEditor,
})

function AuthoringEditor() {
  const { slug } = Route.useParams()
  const { tab, doc } = Route.useSearch()
  const navigate = useNavigate()
  // The state type is pinned explicitly: Route.useLoaderData() does not carry the
  // loader's return type through to here, and everything below reads `detail`.
  const [detail, setDetail] = useState<AuthoringDetail>(Route.useLoaderData())

  const reload = useCallback(
    () =>
      apiFetch<AuthoringDetail>(`/authoring/tutorials/${slug}`)
        .then(setDetail)
        .catch(() => {}),
    [slug],
  )

  // Default to the first page, and recover if the selected one is deleted.
  const activeId = doc && detail.pages.some((p) => p.id === doc) ? doc : detail.pages[0]?.id
  useEffect(() => {
    if (activeId && activeId !== doc) {
      navigate({ to: ".", search: (s: Search) => ({ ...s, doc: activeId }), replace: true })
    }
  }, [activeId, doc, navigate])

  const setTab = (next: string) =>
    navigate({ to: ".", search: (s: Search) => ({ ...s, tab: next as Search["tab"] }) })

  const addPage = async () => {
    try {
      const res = await apiFetch<{ page: { id: string } }>(
        `/authoring/tutorials/${slug}/pages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pagesRev: detail.pagesRev, afterPageId: activeId }),
        },
      )
      await reload()
      navigate({ to: ".", search: (s: Search) => ({ ...s, doc: res.page.id }) })
    } catch (err) {
      toast.error(conflictAwareMessage(err, "Could not add a page"))
    }
  }

  const movePage = async (id: string, delta: -1 | 1) => {
    const ids = detail.pages.map((p) => p.id)
    const i = ids.indexOf(id)
    const j = i + delta
    if (i < 0 || j < 0 || j >= ids.length) return
    ;[ids[i], ids[j]] = [ids[j]!, ids[i]!]
    try {
      await apiFetch(`/authoring/tutorials/${slug}/pages/reorder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pagesRev: detail.pagesRev, order: ids }),
      })
      await reload()
    } catch (err) {
      toast.error(conflictAwareMessage(err, "Could not reorder pages"))
      await reload()
    }
  }

  const deletePage = async (id: string) => {
    try {
      await apiFetch(`/authoring/tutorials/${slug}/pages/${id}/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pagesRev: detail.pagesRev }),
      })
      await reload()
    } catch (err) {
      toast.error(conflictAwareMessage(err, "Could not delete the page"))
    }
  }

  const setPublished = async (published: boolean) => {
    try {
      await apiFetch(`/authoring/tutorials/${slug}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rev: detail.configRev, published }),
      })
      toast.success(published ? "Published" : "Moved back to draft")
      await reload()
    } catch (err) {
      toast.error(conflictAwareMessage(err, "Could not change publishing"))
      await reload()
    }
  }

  const { data: session } = authClient.useSession()
  // Whether the Container tab exists at all. The server enforces the same rule
  // independently; this only avoids offering something that would be refused.
  const [capabilities, setCapabilities] = useState<Capabilities | undefined>()
  const [helpOpen, setHelpOpen] = useState(false)
  useEffect(() => {
    apiFetch<MeResponse>("/me").then((m) => setCapabilities(m.capabilities)).catch(() => {})
  }, [])
  // The document key mirrors the server's vocabulary: a page id when editing a
  // page, otherwise the tab name.
  const presenceDoc = tab === "pages" && activeId ? `page:${activeId}` : tab
  const presence = usePresence(slug, presenceDoc)

  const assetNames = detail.assets.map((a) => a.name)

  const drafts = usePageDrafts(slug)
  const dirtyCount = drafts.dirtyIds.length

  const savePages = async () => {
    try {
      const { saved, conflictedPageId } = await drafts.save()
      if (conflictedPageId) {
        // Show the page that failed, so the dialog is about something visible.
        navigate({ to: ".", search: (s: Search) => ({ ...s, doc: conflictedPageId }) })
        return
      }
      if (saved > 0) toast.success(`Saved ${saved} page${saved === 1 ? "" : "s"}`)
      await reload()
    } catch (err) {
      toast.error(conflictAwareMessage(err, "Could not save the pages"))
    }
  }

  // Drafts are in memory only, so a reload loses them. The browser decides the
  // wording; all we can do is ask it to intervene.
  useEffect(() => {
    if (dirtyCount === 0) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirtyCount])

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      <header className="shrink-0 border-b border-border px-6 py-3">
        <div className="flex items-center gap-3">
          <Link to="/authoring" aria-label="Back to tutorials">
            <Button variant="ghost" size="icon">
              <ChevronLeftIcon className="size-4" />
            </Button>
          </Link>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-lg font-semibold">{detail.title}</h1>
              {detail.status === "published" ? (
                <Badge variant="default">Published</Badge>
              ) : (
                <Badge variant="outline">Draft</Badge>
              )}
            </div>
            <p className="font-mono text-xs text-muted-foreground">{detail.slug}</p>
          </div>

          {detail.status === "published" && (
            <Link to="/tutorials/$slug" params={{ slug }}>
              <Button variant="ghost" size="sm">
                <ExternalLinkIcon className="size-4" />
                View
              </Button>
            </Link>
          )}
          <Button variant="ghost" size="sm" onClick={() => setHelpOpen(true)}>
            <CircleQuestionMarkIcon className="size-4" />
            Help
          </Button>
          <PresenceBar
            peers={Object.values(presence).flat()}
            selfId={session?.user?.id}
            label="Also here"
          />
          <div className="flex items-center gap-2">
            <Label htmlFor="pub" className="text-sm">
              Published
            </Label>
            <Switch
              id="pub"
              checked={detail.status === "published"}
              onCheckedChange={(checked: boolean) => setPublished(checked)}
            />
          </div>
        </div>

        {detail.mirrorError && (
          <Alert variant="destructive" className="mt-3">
            <AlertTriangleIcon className="size-4" />
            <AlertTitle>Saved here, but not written to disk</AlertTitle>
            <AlertDescription>
              {detail.mirrorError}. Learners would start containers built from the previous
              version, so this tutorial cannot be published until it is resolved.
            </AlertDescription>
          </Alert>
        )}
      </header>

      <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
        <TabsList className="mx-6 mt-3 w-fit shrink-0">
          <TabsTrigger value="pages">Pages</TabsTrigger>
          <TabsTrigger value="images">Images</TabsTrigger>
          {capabilities?.composeEditingEnabled && (
            <TabsTrigger value="compose">Container</TabsTrigger>
          )}
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="details">Details</TabsTrigger>
        </TabsList>

        <TabsContent value="pages" className="mt-3 flex min-h-0 flex-1 overflow-hidden">
          <aside className="flex w-64 shrink-0 flex-col border-r border-border">
            <div className="flex items-center justify-between px-4 py-2">
              <span className="text-xs font-medium text-muted-foreground">
                {detail.pages.length} page{detail.pages.length === 1 ? "" : "s"}
              </span>
              <Button variant="ghost" size="sm" onClick={addPage}>
                <PlusIcon className="size-4" />
                Add
              </Button>
            </div>
            {/* One save for every page. Pages used to autosave; they no longer
                do, so this is the only thing that writes them. */}
            <div className="flex items-center gap-2 border-y border-border px-4 py-2">
              <Button size="sm" onClick={savePages} disabled={drafts.saving || dirtyCount === 0}>
                {drafts.saving ? "Saving…" : "Save pages"}
              </Button>
              <span className="text-xs text-muted-foreground">
                {dirtyCount === 0
                  ? "All saved"
                  : `${dirtyCount} unsaved page${dirtyCount === 1 ? "" : "s"}`}
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {detail.pages.map((p, i) => (
                <div
                  key={p.id}
                  className={`group flex items-center gap-1 rounded-md px-2 py-1.5 text-sm ${
                    p.id === activeId ? "bg-secondary" : "hover:bg-muted/60"
                  }`}
                >
                  <button
                    onClick={() => navigate({ to: ".", search: (s: Search) => ({ ...s, doc: p.id }) })}
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    <span className="mr-2 text-xs text-muted-foreground">{p.position}</span>
                    {drafts.drafts[p.id]?.title || p.title || `Page ${p.position}`}
                    {drafts.drafts[p.id]?.dirty && (
                      <span
                        className="ml-1.5 text-muted-foreground"
                        title="Unsaved changes"
                        aria-label="Unsaved changes"
                      >
                        •
                      </span>
                    )}
                  </button>
                  <PresenceBar peers={presence[`page:${p.id}`] ?? []} selfId={session?.user?.id} />
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-6 opacity-0 group-hover:opacity-100 data-[popup-open]:opacity-100"
                          aria-label={`Actions for page ${p.position}`}
                        >
                          <MoreVerticalIcon className="size-3.5" />
                        </Button>
                      }
                    />
                    <DropdownMenuContent align="end">
                      {/* Up/down rather than drag: keyboard-accessible without a
                          dnd library, and tutorials have only a few pages. */}
                      <DropdownMenuGroup>
                        <DropdownMenuItem disabled={i === 0} onClick={() => movePage(p.id, -1)}>
                          <ArrowUpIcon className="size-4" />
                          Move up
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={i === detail.pages.length - 1}
                          onClick={() => movePage(p.id, 1)}
                        >
                          <ArrowDownIcon className="size-4" />
                          Move down
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={detail.pages.length <= 1}
                          onClick={() => deletePage(p.id)}
                        >
                          <Trash2Icon className="size-4" />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ))}
            </div>
          </aside>

          <div className="min-w-0 flex-1">
            {activeId ? (
              <PageEditor
                slug={slug}
                pageId={activeId}
                draft={drafts.drafts[activeId]}
                onSeed={drafts.seed}
                onEdit={drafts.edit}
                assetNames={assetNames}
                pageCount={detail.pages.length}
                position={detail.pages.find((p) => p.id === activeId)?.position ?? 1}
              />
            ) : (
              <p className="p-6 text-sm text-muted-foreground">This tutorial has no pages.</p>
            )}
          </div>
        </TabsContent>

        <TabsContent value="images" className="mt-0 min-h-0 flex-1 overflow-y-auto">
          <AssetPanel slug={slug} assets={detail.assets} onChanged={reload} />
        </TabsContent>

        {capabilities?.composeEditingEnabled && (
          <TabsContent value="compose" className="mt-3 min-h-0 flex-1 overflow-hidden">
            <ComposeTab slug={slug} />
          </TabsContent>
        )}

        {/* Keyed on the tutorial so switching tutorials refetches rather than
            showing the previous one's versions for a frame. */}
        <TabsContent value="history" className="mt-3 min-h-0 flex-1 overflow-hidden">
          <HistoryTab key={slug} slug={slug} detail={detail} />
        </TabsContent>

        <TabsContent value="details" className="mt-0 min-h-0 flex-1 overflow-y-auto">
          <ConfigForm key={detail.configRev} slug={slug} detail={detail} onSaved={reload} />
          <div className="mx-auto max-w-2xl border-t border-border px-6 py-6">
            <h2 className="text-sm font-medium">Delete this tutorial</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Removes its pages and images. The folder in the content directory is left in
              place, because it may hold files this app does not manage.
            </p>
            <ConfirmDialog
              trigger={
                <Button variant="destructive" size="sm" className="mt-3">
                  <Trash2Icon className="size-4" />
                  Delete tutorial
                </Button>
              }
              title={`Delete "${detail.title}"?`}
              description="This removes the tutorial, its pages and its images. It cannot be undone."
              confirmLabel="Delete tutorial"
              destructive
              onConfirm={async () => {
                try {
                  await apiFetch(`/authoring/tutorials/${slug}/delete`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ confirmSlug: slug }),
                  })
                  toast.success("Tutorial deleted")
                  navigate({ to: "/authoring" })
                } catch (err) {
                  toast.error(
                    err instanceof ApiError
                      ? (err.serverMessage ?? "Could not delete")
                      : "Could not delete",
                  )
                }
              }}
            />
          </div>
        </TabsContent>
      </Tabs>

      {/* Opens on the authoring guide; the security guide is a tab away, and is
          what the compose editor's findings link straight into. */}
      <DocsDialog
        open={helpOpen}
        doc="writing-tutorials"
        section={null}
        onOpenChange={setHelpOpen}
      />

      {/* Raised by "Save pages" when one page lost the revision race. The pages
          saved before it were written; only this one is still pending. */}
      <ConflictDialog
        conflict={drafts.conflict?.conflict ?? null}
        theirText={String(drafts.conflict?.conflict.current.content ?? "")}
        mineText={drafts.conflict ? (drafts.drafts[drafts.conflict.pageId]?.content ?? "") : ""}
        language="markdown"
        onKeepMine={drafts.keepMine}
        onTakeTheirs={drafts.takeTheirs}
        onDismiss={drafts.dismissConflict}
      />
    </div>
  )
}

// A 409 here means the page list moved under us rather than a text clash, so the
// fix is always "reload and retry" rather than a merge dialog.
function conflictAwareMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return "Someone else changed this tutorial. Reloading."
    if (err.serverMessage) return err.serverMessage
  }
  return fallback
}
