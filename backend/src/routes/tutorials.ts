import { createMiddleware } from "hono/factory";
import type { App } from "../http/context.js";
import { canTeach, isStudent } from "../../../shared/roles.js";
import type { AuthUser } from "../auth.js";
import { getActiveEnrollmentForUser } from "../classes.js";
import { findUserSessionForSlug } from "../sessions/sessions.js";
import { listTutorials, getTutorial, isDraftTutorial } from "../tutorials/tutorials.js";
import { getDbTutorialBySlug, getDbAsset } from "../tutorials/tutorial-store.js";

/** Refuses a class student any tutorial outside their class, or they could read material they were never given. */
const withTutorialAccess = createMiddleware<{ Variables: { user: AuthUser } }>(async (c, next) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (isStudent(user)) {
        const enr = await getActiveEnrollmentForUser(user.id);
        if (!enr?.class.tutorialSlugs.includes(c.req.param("slug") ?? "")) {
            return c.json({ error: "forbidden" }, 403);
        }
    }
    await next();
});

export function registerTutorialRoutes(app: App): void {
    app.get("/api/tutorials", async (c) => {
        const user = c.get("user");
        if (!user) return c.json({ error: "unauthorized" }, 401);
        const all = listTutorials({ includeDrafts: canTeach(user) });
        if (!isStudent(user)) return c.json(all);
        const enr = await getActiveEnrollmentForUser(user.id);
        const allowed = new Set(enr?.class.tutorialSlugs);
        return c.json(all.filter((t) => allowed.has(t.slug)));
    });

    app.get("/api/tutorials/:slug", withTutorialAccess, async (c) => {
        const user = c.get("user");
        const slug = c.req.param("slug");
        // A draft is hidden from non-staff, except from someone who already has it running, so un-publishing never breaks a session.
        if (
            isDraftTutorial(slug) &&
            !canTeach(user) &&
            !(await findUserSessionForSlug(user.id, slug))
        ) {
            return c.json({ error: "not found" }, 404);
        }
        const tutorial = getTutorial(slug);
        if (!tutorial) return c.json({ error: "not found" }, 404);
        return c.json(tutorial);
    });

    // Not under /api/authoring: learners read this, under the same access rules as the tutorial.
    app.get("/api/content/:slug/assets/:name", withTutorialAccess, async (c) => {
        const slug = c.req.param("slug");
        if (isDraftTutorial(slug) && !canTeach(c.get("user"))) return c.json({ error: "not found" }, 404);

        const row = getDbTutorialBySlug(slug);
        // Exact match on the name — no path is built from it, so there is nothing to traverse.
        const asset = row && getDbAsset(row.id, c.req.param("name"));
        if (!asset) return c.json({ error: "not found" }, 404);

        const etag = `"${asset.sha256}"`;
        if (c.req.header("if-none-match") === etag) return c.body(null, 304);

        return c.body(new Uint8Array(asset.data), 200, {
            "Content-Type": asset.contentType,
            "Content-Length": String(asset.size),
            // RFC 5987 encoding on the filename so a crafted name cannot inject a header.
            "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.name)}`,
            // The type was sniffed from the bytes, but nosniff keeps the browser from second-guessing it, and the CSP neuters anything that is not actually an image.
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
            "Cache-Control": "private, max-age=300",
            ETag: etag,
        });
    });
}
