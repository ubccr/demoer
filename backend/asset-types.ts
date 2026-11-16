/** The type comes from the bytes: Content-Type and the extension are attacker-controlled. SVG is deliberately absent: it can carry <script>, so serving one from this origin would be stored XSS. */

export const ALLOWED_ASSET_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const

export type AllowedAssetType = (typeof ALLOWED_ASSET_TYPES)[number]

function startsWith(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false
  return bytes.every((b, i) => buf[offset + i] === b)
}

/** The image type of these bytes, or null if it is not an allowed image. */
export function sniffAssetType(buf: Buffer): AllowedAssetType | null {
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png"
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return "image/jpeg"
  // "GIF87a" / "GIF89a"
  if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return "image/gif"
  // RIFF <4-byte size> WEBP
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp"
  }
  return null
}

// Kept to a conservative set because the name reaches a URL path segment and a Content-Disposition header. ".." is rejected so a name never reads as a path.
const ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function isValidAssetName(name: string): boolean {
  return ASSET_NAME_RE.test(name) && !name.includes("..")
}

export function sanitizeAssetName(raw: string): string | null {
  // basename first: strips any directory component a client may have sent.
  const base = raw.split(/[\\/]/).pop() ?? ""
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "")
  if (!cleaned) return null
  const capped = cleaned.slice(0, 64)
  return isValidAssetName(capped) ? capped : null
}
