const API_BASE = "/api"

/** `message` keeps the `API <path>: <status> <statusText>` wording because callers match on it. */
export class ApiError extends Error {
  readonly status: number
  readonly serverMessage: string | null
  // Null when the response was not JSON. A 409 from the authoring API carries the current revision and document.
  readonly body: unknown

  constructor(path: string, res: Response, serverMessage: string | null, body: unknown) {
    super(`API ${path}: ${res.status} ${res.statusText}`)
    this.name = "ApiError"
    this.status = res.status
    this.serverMessage = serverMessage
    this.body = body
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
  })
  if (!res.ok) {
    // Routes report failures as { error } and better-auth as { message }; a non-JSON body (a proxy's own error page) just leaves this null.
    const body = await res.json().catch(() => null)
    const message =
      body && typeof body === "object"
        ? ((body as Record<string, unknown>).error ?? (body as Record<string, unknown>).message)
        : null
    throw new ApiError(path, res, typeof message === "string" ? message : null, body)
  }
  return res.json()
}

/** A JSON POST. With no body it sends `{}`, which every route accepts. */
export function apiPost<T>(path: string, body: unknown = {}): Promise<T> {
  return apiFetch<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}
