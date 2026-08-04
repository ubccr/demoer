import { useRef, useState } from "react"
import { toast } from "sonner"
import { ApiError } from "@/lib/api"
import type { TutorialAssetMeta } from "@/types"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { ConfirmDialog } from "@/components/ConfirmDialog"
import { UploadIcon, CopyIcon, Trash2Icon, CheckIcon } from "lucide-react"

const MAX_BYTES_PER_TUTORIAL = 20 * 1024 * 1024

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1048576).toFixed(1)} MB`
}

export function AssetPanel({
  slug,
  assets,
  onChanged,
}: {
  slug: string
  assets: TutorialAssetMeta[]
  onChanged: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)

  const used = assets.reduce((n, a) => n + a.size, 0)

  const upload = async (files: FileList | null) => {
    if (!files?.length) return
    setBusy(true)
    try {
      for (const file of Array.from(files)) {
        const form = new FormData()
        form.append("file", file)
        // Not apiFetch: the browser must set the multipart boundary itself, so
        // no Content-Type header can be supplied here.
        const res = await fetch(`/api/${`authoring/tutorials/${slug}/assets`}`, {
          method: "POST",
          credentials: "include",
          body: form,
        })
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null
          toast.error(body?.error ?? `Could not upload ${file.name}`)
          continue
        }
        toast.success(`Uploaded ${file.name}`)
      }
      onChanged()
    } catch (err) {
      toast.error(err instanceof ApiError ? (err.serverMessage ?? "Upload failed") : "Upload failed")
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ""
    }
  }

  const remove = async (asset: TutorialAssetMeta, force = false) => {
    const res = await fetch(`/api/authoring/tutorials/${slug}/assets/${asset.id}/delete`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force }),
    })
    if (res.status === 409) {
      const body = (await res.json()) as { referencedBy: string[] }
      // Deleting anyway is allowed, but the author should know it breaks pages.
      toast.error(
        `${asset.name} is used on ${body.referencedBy.length} page(s). Remove those references, or delete it again to confirm.`,
        { action: { label: "Delete anyway", onClick: () => void remove(asset, true).then(onChanged) } },
      )
      return
    }
    if (!res.ok) {
      toast.error(`Could not delete ${asset.name}`)
      return
    }
    toast.success(`Deleted ${asset.name}`)
    onChanged()
  }

  const copyMarkdown = async (name: string) => {
    try {
      await navigator.clipboard.writeText(`![](${name})`)
      setCopied(name)
      setTimeout(() => setCopied(null), 1500)
    } catch {
      // Clipboard can reject in an insecure context; nothing to recover.
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <div>
        <h2 className="text-sm font-medium">Images</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Reference an image from a page with <code>![](name.png)</code>. PNG, JPEG, GIF and
          WebP, up to 2 MB each.
        </p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        className="sr-only"
        onChange={(e) => upload(e.target.files)}
      />
      <Button variant="secondary" disabled={busy} onClick={() => inputRef.current?.click()}>
        <UploadIcon className="size-4" />
        {busy ? "Uploading…" : "Upload images"}
      </Button>

      <div className="space-y-1">
        <Progress value={(used / MAX_BYTES_PER_TUTORIAL) * 100} />
        <p className="text-xs text-muted-foreground">
          {formatBytes(used)} of {formatBytes(MAX_BYTES_PER_TUTORIAL)} used · {assets.length} of 20
          images
        </p>
      </div>

      {assets.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No images yet.</p>
      ) : (
        <ul className="grid gap-2">
          {assets.map((a) => (
            <li
              key={a.id}
              className="flex items-center gap-3 rounded-md border border-border p-2"
            >
              <img
                src={`/api/content/${encodeURIComponent(slug)}/assets/${encodeURIComponent(a.name)}`}
                alt=""
                className="size-12 shrink-0 rounded object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate font-mono text-sm">{a.name}</p>
                <p className="text-xs text-muted-foreground">
                  {a.contentType.replace("image/", "").toUpperCase()} · {formatBytes(a.size)}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => copyMarkdown(a.name)}
                aria-label={`Copy markdown for ${a.name}`}
              >
                {copied === a.name ? (
                  <CheckIcon className="size-4" />
                ) : (
                  <CopyIcon className="size-4" />
                )}
                Markdown
              </Button>
              <ConfirmDialog
                trigger={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${a.name}`}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                }
                title={`Delete ${a.name}?`}
                description="Pages that reference this image will show a broken image."
                confirmLabel="Delete image"
                destructive
                onConfirm={() => remove(a)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
