import { createMiddleware } from "hono/factory"
import { validator } from "hono/validator"
import type { z } from "zod"
import { canTeach, isAdmin } from "../../../shared/roles.js"
import type { AuthUser } from "../auth.js"

type Authed = { Variables: { user: AuthUser } }

/** After one of these, `c.get("user")` is non-null in the handler. */
export const requireUser = createMiddleware<Authed>(async (c, next) => {
  if (!c.get("user")) return c.json({ error: "unauthorized" }, 401)
  await next()
})

export const requireTeacher = createMiddleware<Authed>(async (c, next) => {
  if (!c.get("user")) return c.json({ error: "unauthorized" }, 401)
  if (!canTeach(c.get("user"))) return c.json({ error: "forbidden" }, 403)
  await next()
})

export const requireAdmin = createMiddleware<Authed>(async (c, next) => {
  if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403)
  await next()
})

/** Validates the JSON body; read it with `c.req.valid("json")`. A request with no JSON body is validated as `{}`, so a schema of optional fields accepts a bare POST. */
export function json<T extends z.ZodTypeAny>(schema: T) {
  return validator("json", (value, c) => {
    const parsed = schema.safeParse(value)
    if (parsed.success) return parsed.data as z.infer<T>
    const issue = parsed.error.issues[0]
    const where = issue?.path.join(".")
    return c.json({ error: where ? `${where}: ${issue?.message}` : (issue?.message ?? "invalid request") }, 400)
  })
}
