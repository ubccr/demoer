import type { App } from "../http/context.js";
import { canTeach, isStudent } from "../auth.js";
import { getActiveEnrollmentForUser } from "../classes.js";
import { findUserSessionForSlug } from "../sessions/sessions.js";
import { listTutorials, getTutorial, isDraftTutorial } from "../tutorials/tutorials.js";
import { getDbTutorialBySlug, getDbAsset } from "../tutorials/tutorial-store.js";

export function registerTutorialRoutes(app: App): void {
    app.get("/api/tutorials", async (c) => {
        const user = c.get("user");
        if (!user) return c.json({ error: "unauthorized" }, 401);
        const all = listTutorials({ includeDrafts: canTeach(user) });
        // Only class students are scoped; registered users/teachers/admins see all.
        if (!isStudent(user)) return c.json(all);
        const enr = await getActiveEnrollmentForUser(user.id);
        if (!enr) return c.json([]);
        const allowed = new Set(enr.class.tutorialSlugs);
        return c.json(all.filter((t) => allowed.has(t.slug)));
    });

    app.get("/api/tutorials/:slug", async (c) => {
        const user = c.get("user");
        if (!user) return c.json(null, 401);
        const slug = c.req.param("slug");
        if (isStudent(user)) {
            const enr = await getActiveEnrollmentForUser(user.id);
            if (!enr || !enr.class.tutorialSlugs.includes(slug))
                return c.json({ error: "forbidden" }, 403);
        }
        // A draft is hidden from non-staff, except from someone who already has it running, so un-publishing never breaks a session.
        if (
            isDraftTutorial(slug) &&
            !canTeach(user) &&
            !(await findUserSessionForSlug(user.id, slug))
        ) {
            return c.json(null, 404);
        }
        const tutorial = getTutorial(slug);
        if (!tutorial) return c.json(null, 404);
        return c.json(tutorial);
    });

    // Not under /api/authoring: learners read this, under the same access rules as the tutorial.
    app.get("/api/content/:slug/assets/:name", async (c) => {
        const user = c.get("user");
        if (!user) return c.json({ error: "unauthorized" }, 401);
        const slug = c.req.param("slug");
        const name = c.req.param("name");

        // Class students are scoped to their class's tutorials, or they could enumerate images from material they were never given.
        if (isStudent(user)) {
            const enr = await getActiveEnrollmentForUser(user.id);
            if (!enr || !enr.class.tutorialSlugs.includes(slug))
                return c.json({ error: "forbidden" }, 403);
        }
        if (isDraftTutorial(slug) && !canTeach(user)) return c.json({ error: "not found" }, 404);

        const row = getDbTutorialBySlug(slug);
        if (!row) return c.json({ error: "not found" }, 404);
        // Exact match on the name — no path is built from it, so there is nothing to traverse.
        const asset = getDbAsset(row.id, name);
        if (!asset) return c.json({ error: "not found" }, 404);

        const etag = `"${asset.sha256}"`;
        if (c.req.header("if-none-match") === etag) return c.body(null, 304);

        // RFC 5987 encoding on the filename so a crafted name cannot inject a header.
        const encoded = encodeURIComponent(asset.name);
        return c.body(new Uint8Array(asset.data), 200, {
            "Content-Type": asset.contentType,
            "Content-Length": String(asset.size),
            "Content-Disposition": `inline; filename*=UTF-8''${encoded}`,
            // The type was sniffed from the bytes, but nosniff keeps the browser from second-guessing it, and the CSP neuters anything that is not actually an image.
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
            "Cache-Control": "private, max-age=300",
            ETag: etag,
        });
    });
}
