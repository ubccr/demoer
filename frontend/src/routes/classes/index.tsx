import { useState } from "react"
import { createFileRoute, Link, redirect } from "@tanstack/react-router"
import { toast } from "sonner"
import { apiFetch } from "@/lib/api"
import { fetchSession, canTeach, isAdmin, authClient } from "@/lib/auth"
import type { ClassSummary, TutorialMeta } from "@/types"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from "@/components/ui/command"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import { PlusIcon, UsersIcon, ClockIcon, CheckIcon, GraduationCapIcon, Trash2Icon } from "lucide-react"

interface LoaderData {
  classes: ClassSummary[]
  tutorials: TutorialMeta[]
}

export const Route = createFileRoute("/classes/")({
  beforeLoad: async () => {
    const session = await fetchSession()
    if (!session?.user) throw redirect({ to: "/login" })
    if (!canTeach(session.user)) throw redirect({ to: "/" })
  },
  loader: async (): Promise<LoaderData> => {
    const [classes, tutorials] = await Promise.all([
      apiFetch<ClassSummary[]>("/classes"),
      apiFetch<TutorialMeta[]>("/tutorials"),
    ])
    return { classes, tutorials }
  },
  component: ClassesPage,
})

function fmtExpiry(c: ClassSummary): string {
  if (c.status === "ended") return "Ended"
  const ms = new Date(c.expiresAt).getTime() - Date.now()
  if (ms <= 0) return "Expiring…"
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  return h > 0 ? `${h}h ${m}m left` : `${m}m left`
}

function ClassesPage() {
  const { classes: initial, tutorials } = Route.useLoaderData()
  const [classes, setClasses] = useState<ClassSummary[]>(initial)
  const [open, setOpen] = useState(false)
  const { data: session } = authClient.useSession()
  const admin = isAdmin(session?.user)

  const refresh = () => apiFetch<ClassSummary[]>("/classes").then(setClasses).catch(() => {})

  const removeClass = async (id: string, name: string) => {
    setClasses((prev) => prev.filter((c) => c.id !== id))
    try {
      await apiFetch(`/classes/${id}/delete`, { method: "POST" })
      toast.success(`Deleted ${name}`)
    } catch {
      toast.error("Could not delete class")
      refresh()
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-4xl px-6 py-8">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Classes</h1>
            <p className="text-sm text-muted-foreground">Start a class and share its invite code.</p>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button><PlusIcon className="size-4" />New class</Button>} />
            <CreateClassDialog
              tutorials={tutorials}
              onCreated={() => {
                setOpen(false)
                refresh()
              }}
            />
          </Dialog>
        </div>

        {classes.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">No classes yet. Create your first one.</p>
        ) : (
          <div className="grid gap-3">
            {classes.map((c) => (
              <Card key={c.id} className="transition-colors hover:bg-muted/40">
                <CardContent className="flex items-center justify-between gap-4 py-4">
                  <Link to="/classes/$id" params={{ id: c.id }} className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">{c.name}</span>
                      {c.status === "active" ? (
                        <Badge variant="default">Active</Badge>
                      ) : (
                        <Badge variant="outline">Ended</Badge>
                      )}
                      {c.status === "active" && !c.joinOpen && (
                        <Badge variant="secondary">Closed</Badge>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
                      <span className="font-mono tracking-wider">{c.inviteCode}</span>
                      <span className="flex items-center gap-1"><UsersIcon className="size-3" />{c.studentCount}</span>
                      <span className="flex items-center gap-1"><ClockIcon className="size-3" />{fmtExpiry(c)}</span>
                      {admin && c.teacherName && (
                        <span className="flex items-center gap-1"><GraduationCapIcon className="size-3" />{c.teacherName}</span>
                      )}
                    </div>
                  </Link>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="text-xs text-muted-foreground">{c.tutorialSlugs.length} tutorial{c.tutorialSlugs.length === 1 ? "" : "s"}</span>
                    <ConfirmDialog
                      trigger={
                        <Button variant="ghost" size="icon" aria-label="Delete class" className="text-muted-foreground hover:text-destructive">
                          <Trash2Icon className="size-4" />
                        </Button>
                      }
                      title={`Delete "${c.name}"?`}
                      description="This permanently deletes the class and signs out any students. This can't be undone."
                      confirmLabel="Delete class"
                      destructive
                      onConfirm={() => removeClass(c.id, c.name)}
                    />
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </main>
    </div>
  )
}

function CreateClassDialog({ tutorials, onCreated }: { tutorials: TutorialMeta[]; onCreated: () => void }) {
  const [name, setName] = useState("")
  const [duration, setDuration] = useState(180)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  const toggle = (slug: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      next.has(slug) ? next.delete(slug) : next.add(slug)
      return next
    })
  }

  const create = async () => {
    if (selected.size === 0) {
      toast.error("Select at least one tutorial")
      return
    }
    setBusy(true)
    try {
      await apiFetch("/classes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, tutorialSlugs: [...selected], durationMinutes: duration }),
      })
      toast.success("Class created")
      onCreated()
    } catch {
      toast.error("Could not create class")
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>New class</DialogTitle>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="cname">Class name</Label>
          <Input id="cname" value={name} onChange={(e) => setName(e.target.value)} placeholder="Algebra 201 — Period 3" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cdur">Duration (minutes)</Label>
          <Input id="cdur" type="number" min={1} max={1440} value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label>Available tutorials</Label>
            <span className="text-xs text-muted-foreground">{selected.size} selected</span>
          </div>
          <Command className="rounded-md border border-border">
            <CommandInput placeholder="Search tutorials…" />
            <CommandList className="max-h-56">
              <CommandEmpty>No tutorials found.</CommandEmpty>
              <CommandGroup>
                {tutorials.map((t) => (
                  <CommandItem
                    key={t.slug}
                    value={`${t.title} ${t.slug} ${t.tags.join(" ")}`}
                    onSelect={() => toggle(t.slug)}
                    className="gap-2"
                  >
                    <CheckIcon className={cn("size-4", selected.has(t.slug) ? "opacity-100" : "opacity-0")} />
                    <span>{t.title}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{t.difficulty}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </div>
      </div>
      <DialogFooter>
        <Button onClick={create} disabled={busy} className="w-full">
          {busy ? "Creating…" : "Create class"}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
