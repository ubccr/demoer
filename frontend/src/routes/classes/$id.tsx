import { useCallback, useEffect, useRef, useState } from "react"
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"
import { apiFetch } from "@/lib/api"
import { fetchSession, canTeach } from "@/lib/auth"
import type { ClassDetail } from "@/types"
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import {
  ChevronLeftIcon,
  CopyIcon,
  LinkIcon,
  CheckIcon,
  ClockIcon,
  UsersIcon,
  PlayIcon,
  CircleIcon,
  CircleStopIcon,
  Trash2Icon,
} from "lucide-react"

// Human-readable time left until a class expires; refreshed by the page's poll.
function fmtRemaining(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return "Expiring…"
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  return h > 0 ? `${h}h ${m}m remaining` : `${m}m remaining`
}

const REFRESH_MS = 4000

export const Route = createFileRoute("/classes/$id")({
  beforeLoad: async () => {
    const session = await fetchSession()
    if (!session?.user) throw redirect({ to: "/login" })
    if (!canTeach(session.user)) throw redirect({ to: "/" })
  },
  loader: ({ params }) => apiFetch<ClassDetail>(`/classes/${params.id}`),
  component: ClassDetailPage,
  errorComponent: () => (
    <div className="flex h-full items-center justify-center">
      <p className="text-sm text-destructive">Class not found</p>
    </div>
  ),
})

function StatCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <Card>
      <CardContent className="flex items-center gap-3 py-4">
        <span className="text-muted-foreground">{icon}</span>
        <div>
          <div className="text-2xl font-semibold tabular-nums">{value}</div>
          <div className="text-xs text-muted-foreground">{label}</div>
        </div>
      </CardContent>
    </Card>
  )
}

function ClassDetailPage() {
  const initial = Route.useLoaderData()
  const navigate = useNavigate()
  const [data, setData] = useState<ClassDetail>(initial)
  const [copied, setCopied] = useState(false)
  const [copiedLink, setCopiedLink] = useState(false)
  const [ending, setEnding] = useState(false)
  const [extendOpen, setExtendOpen] = useState(false)
  const [extendValue, setExtendValue] = useState("30")
  const [extending, setExtending] = useState(false)
  const [savingJoin, setSavingJoin] = useState(false)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  // A toggle in flight is newer than anything the 4s poll can report, so the
  // poll must not overwrite it and flicker the switch back.
  const savingJoinRef = useRef(false)

  const cls = data.class
  const active = cls.status === "active"

  const load = useCallback(() => {
    apiFetch<ClassDetail>(`/classes/${cls.id}`)
      .then((next) =>
        setData((prev) =>
          savingJoinRef.current
            ? { ...next, class: { ...next.class, joinOpen: prev.class.joinOpen } }
            : next,
        ),
      )
      .catch(() => {})
  }, [cls.id])

  useEffect(() => {
    if (!active) return
    timer.current = setInterval(load, REFRESH_MS)
    return () => {
      if (timer.current) clearInterval(timer.current)
    }
  }, [active, load])

  const copy = () => {
    navigator.clipboard.writeText(cls.inviteCode).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  // One-click link: lands students on the class-only login and auto-enters the code.
  const copyLink = () => {
    const url = `${window.location.origin}/login?code=${encodeURIComponent(cls.inviteCode)}`
    navigator.clipboard.writeText(url).then(() => {
      setCopiedLink(true)
      setTimeout(() => setCopiedLink(false), 1500)
    })
  }

  const extend = async () => {
    const minutes = Math.round(Number(extendValue))
    if (!Number.isFinite(minutes) || minutes <= 0) {
      toast.error("Enter a positive number of minutes")
      return
    }
    setExtending(true)
    try {
      const res = await apiFetch<{ clamped: boolean; maxDurationMinutes: number }>(
        `/classes/${cls.id}/extend`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ minutes }),
        },
      )
      if (res.clamped) {
        const cap = res.maxDurationMinutes
        const capText =
          cap % 60 === 0 ? `${cap / 60}h` : `${cap}m`
        toast.warning(`Capped at the ${capText} maximum class duration`)
      } else {
        toast.success(`Added ${minutes} minute${minutes === 1 ? "" : "s"}`)
      }
      setExtendOpen(false)
      setExtendValue("30")
      load()
    } catch {
      toast.error("Could not extend class")
    } finally {
      setExtending(false)
    }
  }

  // Optimistic: the switch moves at once, and rolls back if the write fails.
  const setJoinOpen = async (open: boolean) => {
    const previous = cls.joinOpen
    savingJoinRef.current = true
    setSavingJoin(true)
    setData((d) => ({ ...d, class: { ...d.class, joinOpen: open } }))
    try {
      await apiFetch(`/classes/${cls.id}/join-open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ open }),
      })
      toast.success(open ? "Class is open to new students" : "Class is closed to new students")
    } catch {
      setData((d) => ({ ...d, class: { ...d.class, joinOpen: previous } }))
      toast.error("Could not change joining")
    } finally {
      savingJoinRef.current = false
      setSavingJoin(false)
    }
  }

  const endClass = async () => {
    setEnding(true)
    try {
      await apiFetch(`/classes/${cls.id}/end`, { method: "POST" })
      toast.success("Class ended")
      load()
    } catch {
      toast.error("Could not end class")
    } finally {
      setEnding(false)
    }
  }

  const deleteClass = async () => {
    try {
      await apiFetch(`/classes/${cls.id}/delete`, { method: "POST" })
      toast.success(`Deleted ${cls.name}`)
      navigate({ to: "/classes" })
    } catch {
      toast.error("Could not delete class")
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-4xl px-6 py-8">
        <button
          onClick={() => navigate({ to: "/classes" })}
          className="mb-4 flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ChevronLeftIcon className="size-4" /> All classes
        </button>

        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">{cls.name}</h1>
              {active ? <Badge variant="default">Active</Badge> : <Badge variant="outline">Ended</Badge>}
              {active && !cls.joinOpen && <Badge variant="secondary">Closed to new students</Badge>}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {cls.tutorialSlugs.join(", ")}
            </p>
            {active && (
              <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
                <ClockIcon className="size-3.5" />
                {fmtRemaining(cls.expiresAt)}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {active && (
              <Dialog open={extendOpen} onOpenChange={setExtendOpen}>
                <DialogTrigger
                  render={
                    <Button variant="outline" size="sm">
                      <ClockIcon className="size-4" />
                      Extend
                    </Button>
                  }
                />
                <DialogContent className="sm:max-w-sm">
                  <DialogHeader>
                    <DialogTitle>Extend class time</DialogTitle>
                  </DialogHeader>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      extend()
                    }}
                    className="space-y-4"
                  >
                    <div className="space-y-1.5">
                      <Label htmlFor="extend-min">Minutes to add</Label>
                      <Input
                        id="extend-min"
                        type="number"
                        min={1}
                        value={extendValue}
                        onChange={(e) => setExtendValue(e.target.value)}
                        autoFocus
                      />
                      <p className="text-xs text-muted-foreground">
                        Currently {fmtRemaining(cls.expiresAt)}.
                      </p>
                    </div>
                    <DialogFooter>
                      <Button type="submit" disabled={extending} className="w-full">
                        {extending ? "Extending…" : "Add time"}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            )}
            {active && (
              <ConfirmDialog
                trigger={
                  <Button variant="outline" size="sm" disabled={ending}>
                    <CircleStopIcon className="size-4" />
                    {ending ? "Ending…" : "End class"}
                  </Button>
                }
                title={`End "${cls.name}"?`}
                description="Students will be signed out and their tutorial containers stopped. You can still view the class and its history afterward."
                confirmLabel="End class"
                onConfirm={endClass}
              />
            )}
            <ConfirmDialog
              trigger={
                <Button variant="destructive" size="sm">
                  <Trash2Icon className="size-4" />
                  Delete
                </Button>
              }
              title={`Delete "${cls.name}"?`}
              description="This permanently deletes the class and its history, and signs out any students. This can't be undone."
              confirmLabel="Delete class"
              destructive
              onConfirm={deleteClass}
            />
          </div>
        </div>

        {active && (
          <Card className="mb-6">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 py-5">
              <div>
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Invite code</div>
                <div
                  className={
                    cls.joinOpen
                      ? "font-mono text-4xl font-bold tracking-[0.3em]"
                      : "font-mono text-4xl font-bold tracking-[0.3em] text-muted-foreground/50"
                  }
                >
                  {cls.inviteCode}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" onClick={copy} disabled={!cls.joinOpen}>
                  {copied ? <CheckIcon className="size-4 text-emerald-500" /> : <CopyIcon className="size-4" />}
                  {copied ? "Copied" : "Copy code"}
                </Button>
                <Button variant="outline" onClick={copyLink} disabled={!cls.joinOpen}>
                  {copiedLink ? <CheckIcon className="size-4 text-emerald-500" /> : <LinkIcon className="size-4" />}
                  {copiedLink ? "Copied" : "Copy join link"}
                </Button>
              </div>
            </CardContent>
            <CardFooter className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="join-open" className="text-sm font-medium">
                  Open to new students
                </Label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {cls.joinOpen
                    ? "Anyone with the code can join."
                    : "The code no longer works. Students already in the class keep their access."}
                </p>
              </div>
              <Switch
                id="join-open"
                checked={cls.joinOpen}
                disabled={savingJoin}
                onCheckedChange={(checked: boolean) => setJoinOpen(checked)}
              />
            </CardFooter>
          </Card>
        )}

        <div className="mb-6 grid grid-cols-3 gap-3">
          <StatCard icon={<UsersIcon className="size-5" />} label="Joined" value={data.totals.joined} />
          <StatCard icon={<PlayIcon className="size-5" />} label="Started a tutorial" value={data.totals.started} />
          <StatCard icon={<CircleIcon className="size-5" />} label="In a tutorial now" value={data.totals.inTutorial} />
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Students</CardTitle>
          </CardHeader>
          <CardContent>
            {data.students.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No students have joined yet.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Student</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Tutorials started</TableHead>
                    <TableHead>Joined</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.students.map((s) => (
                    <TableRow key={s.userId}>
                      <TableCell className="font-mono text-xs">{s.displayName}</TableCell>
                      <TableCell>
                        {s.currentTutorial ? (
                          <Badge variant="default" className="gap-1">
                            <CircleIcon className="size-2 fill-current" />
                            {s.currentTutorial}
                          </Badge>
                        ) : s.tutorialsStarted > 0 ? (
                          <Badge variant="secondary">Idle</Badge>
                        ) : (
                          <Badge variant="outline">Joined</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{s.tutorialsStarted}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {new Date(s.joinedAt).toLocaleTimeString()}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
