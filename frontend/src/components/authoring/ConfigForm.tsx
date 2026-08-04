import { useState } from "react"
import { toast } from "sonner"
import { ApiError, apiFetch } from "@/lib/api"
import { isConflict, type AuthoringDetail } from "@/types"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { NativeSelect } from "@/components/ui/native-select"
import { Badge } from "@/components/ui/badge"
import { XIcon } from "lucide-react"

const DIFFICULTIES = ["", "beginner", "intermediate", "advanced"] as const

export function ConfigForm({
  slug,
  detail,
  onSaved,
}: {
  slug: string
  detail: AuthoringDetail
  onSaved: () => void
}) {
  const [title, setTitle] = useState(detail.title)
  const [description, setDescription] = useState(detail.description)
  const [difficulty, setDifficulty] = useState(detail.difficulty)
  const [tags, setTags] = useState<string[]>(detail.tags)
  const [tagDraft, setTagDraft] = useState("")
  const [primary, setPrimary] = useState(detail.primary)
  const [busy, setBusy] = useState(false)

  const addTag = () => {
    const t = tagDraft.trim()
    if (!t) return
    if (!tags.includes(t)) setTags([...tags, t])
    setTagDraft("")
  }

  const save = async () => {
    setBusy(true)
    try {
      await apiFetch(`/authoring/tutorials/${slug}/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rev: detail.configRev,
          title,
          description,
          difficulty,
          tags,
          primary,
        }),
      })
      toast.success("Settings saved")
      onSaved()
    } catch (err) {
      if (err instanceof ApiError && isConflict(err.body)) {
        // Settings are a handful of short fields, so reloading is a kinder
        // resolution than a three-way merge dialog.
        toast.error("Someone else changed these settings. Reloading their version.")
        onSaved()
      } else {
        toast.error(
          err instanceof ApiError ? (err.serverMessage ?? "Could not save") : "Could not save",
        )
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-6">
      <div className="space-y-1.5">
        <Label htmlFor="c-title">Title</Label>
        <Input id="c-title" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="c-desc">Description</Label>
        <Textarea
          id="c-desc"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="One or two sentences shown in the tutorial list."
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="c-diff">Difficulty</Label>
        <NativeSelect
          id="c-diff"
          value={difficulty}
          onChange={(e) => setDifficulty(e.target.value)}
        >
          {DIFFICULTIES.map((d) => (
            <option key={d} value={d}>
              {d === "" ? "Not set" : d}
            </option>
          ))}
        </NativeSelect>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="c-tags">Tags</Label>
        <div className="flex flex-wrap gap-1.5">
          {tags.map((t) => (
            <Badge key={t} variant="secondary" className="gap-1">
              {t}
              <button
                type="button"
                onClick={() => setTags(tags.filter((x) => x !== t))}
                aria-label={`Remove tag ${t}`}
                className="rounded-sm hover:text-destructive"
              >
                <XIcon className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
        <Input
          id="c-tags"
          value={tagDraft}
          onChange={(e) => setTagDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              addTag()
            } else if (e.key === "Backspace" && !tagDraft && tags.length) {
              setTags(tags.slice(0, -1))
            }
          }}
          onBlur={addTag}
          placeholder="Type a tag and press Enter"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="c-primary">Default terminal service</Label>
        <Input
          id="c-primary"
          value={primary}
          onChange={(e) => setPrimary(e.target.value)}
          placeholder="Leave empty to use the first service"
          className="font-mono"
        />
        <p className="text-xs text-muted-foreground">
          The compose service whose terminal opens first. If this does not name a service
          that learners can attach to, the first available one is used.
        </p>
      </div>

      <Button onClick={save} disabled={busy}>
        {busy ? "Saving…" : "Save settings"}
      </Button>
    </div>
  )
}
