const API_BASE = "/api"

/**
 * A non-2xx API response. `message` keeps the original
 * `API <path>: <status> <statusText>` wording so existing callers that match on
 * it still work; `status` and `serverMessage` are there for callers that want to
 * show what the server actually said.
 */
export class ApiError extends Error {
  readonly status: number
  readonly serverMessage: string | null
  // The parsed error body, or null when the response wasn't JSON. Structured
  // failures carry more than a message — a 409 from the authoring API includes
  // the current revision and document so the conflict UI can resolve without a
  // second round trip.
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
    // Routes report failures as { error } and better-auth as { message }; a
    // non-JSON body (a proxy's own error page) just leaves this null.
    const body = await res.json().catch(() => null)
    const message =
      body && typeof body === "object"
        ? ((body as Record<string, unknown>).error ?? (body as Record<string, unknown>).message)
        : null
    throw new ApiError(path, res, typeof message === "string" ? message : null, body)
  }
  return res.json()
}
