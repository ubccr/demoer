import type { App } from "../http/context.js";
import { clientKey } from "../http/client-key.js";
import { createRateLimiter } from "../http/rate-limit.js";
import { canTeach, isAdmin } from "../auth.js";
import {
    createClass,
    listClassesForTeacher,
    getClassDetail,
    getOwnedClass,
    joinClass,
    endClass,
    extendClass,
    deleteClass,
    setClassJoinOpen,
} from "../classes.js";
import { sessionLog } from "../debug.js";

// Joining is unauthenticated and the invite code is short — rate-limit it so codes can't be brute-forced.
const joinRateLimiter = createRateLimiter({ windowMs: 60_000, max: 15 });

export function registerClassRoutes(app: App): void {
    app.post("/api/classes/join", async (c) => {
        if (!joinRateLimiter(clientKey(c))) {
            return c.json({ error: "Too many attempts — try again shortly" }, 429);
        }
        const body = (await c.req.json().catch(() => ({}))) as { code?: string };
        const result = await joinClass(String(body.code ?? ""), c.req.raw.headers);
        if (result.setCookie) c.header("Set-Cookie", result.setCookie);
        return c.json(result.body, result.status);
    });

    app.post("/api/classes", async (c) => {
        const user = c.get("user");
        if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
        const body = (await c.req.json().catch(() => ({}))) as {
            name?: string;
            tutorialSlugs?: string[];
            durationMinutes?: number;
        };
        if (!Array.isArray(body.tutorialSlugs) || body.tutorialSlugs.length === 0) {
            return c.json({ error: "Select at least one tutorial" }, 400);
        }
        try {
            const created = await createClass({
                teacherId: user!.id,
                name: String(body.name ?? "").trim(),
                tutorialSlugs: body.tutorialSlugs,
                durationMinutes: Number(body.durationMinutes) || 180,
            });
            return c.json(created);
        } catch (err) {
            sessionLog.error({ err }, "POST /api/classes failed");
            return c.json(
                {
                    error:
                        err instanceof Error
                            ? err.message
                            : "failed to create class",
                },
                400,
            );
        }
    });

    app.get("/api/classes", async (c) => {
        const user = c.get("user");
        if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
        return c.json(await listClassesForTeacher(user!.id, isAdmin(user)));
    });

    app.get("/api/classes/:id", async (c) => {
        const user = c.get("user");
        if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
        const detail = await getClassDetail(c.req.param("id"), user!.id, isAdmin(user));
        if (!detail) return c.json({ error: "not found" }, 404);
        return c.json(detail);
    });

    app.post("/api/classes/:id/end", async (c) => {
        const user = c.get("user");
        if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
        const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
        if (!cls) return c.json({ error: "not found" }, 404);
        await endClass(cls.id);
        return c.json({ ok: true });
    });

    app.post("/api/classes/:id/extend", async (c) => {
        const user = c.get("user");
        if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
        const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
        if (!cls) return c.json({ error: "not found" }, 404);
        const body = await c.req.json().catch(() => ({}));
        const minutes = Number((body as { minutes?: unknown }).minutes);
        if (!Number.isFinite(minutes) || minutes <= 0)
            return c.json({ error: "minutes must be a positive number" }, 400);
        const result = await extendClass(cls.id, minutes);
        if (!result) return c.json({ error: "class is not active" }, 409);
        return c.json({
            ok: true,
            expiresAt: result.class.expiresAt,
            clamped: result.clamped,
            maxDurationMinutes: result.maxDurationMinutes,
        });
    });

    // Only gates the invite code; enrolled students are unaffected.
    app.post("/api/classes/:id/join-open", async (c) => {
        const user = c.get("user");
        if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
        const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
        if (!cls) return c.json({ error: "not found" }, 404);
        const body = (await c.req.json().catch(() => ({}))) as { open?: unknown };
        if (typeof body.open !== "boolean") {
            return c.json({ error: "open must be a boolean" }, 400);
        }
        await setClassJoinOpen(cls.id, body.open);
        return c.json({ ok: true, joinOpen: body.open });
    });

    app.post("/api/classes/:id/delete", async (c) => {
        const user = c.get("user");
        if (!canTeach(user)) return c.json({ error: "forbidden" }, 403);
        const cls = await getOwnedClass(c.req.param("id"), user!.id, isAdmin(user));
        if (!cls) return c.json({ error: "not found" }, 404);
        await deleteClass(cls.id);
        return c.json({ ok: true });
    });
}
