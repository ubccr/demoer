import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { App } from "../http/context.js";
import { clientKey } from "../http/client-key.js";
import { json, requireTeacher } from "../http/guards.js";
import { createRateLimiter } from "../http/rate-limit.js";
import { isAdmin } from "../../../shared/roles.js";
import type { AuthUser } from "../auth.js";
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
    type ClassRow,
} from "../classes.js";
import { classLog } from "../debug.js";

// Joining is unauthenticated and the invite code is short — rate-limit it so codes can't be brute-forced.
const joinRateLimiter = createRateLimiter({ windowMs: 60_000, max: 15 });

/** Loads the class named by `:id` for its teacher, or for any admin. */
const withOwnedClass = createMiddleware<{
    Variables: { user: AuthUser; class: ClassRow };
}>(async (c, next) => {
    const user = c.get("user");
    const cls = await getOwnedClass(c.req.param("id") ?? "", user.id, isAdmin(user));
    if (!cls) return c.json({ error: "not found" }, 404);
    c.set("class", cls);
    await next();
});

export function registerClassRoutes(app: App): void {
    app.post(
        "/api/classes/join",
        json(z.object({ code: z.string().default("") })),
        async (c) => {
            if (!joinRateLimiter(clientKey(c))) {
                return c.json({ error: "Too many attempts — try again shortly" }, 429);
            }
            const result = await joinClass(c.req.valid("json").code, c.req.raw.headers);
            if (result.setCookie) c.header("Set-Cookie", result.setCookie);
            return c.json(result.body, result.status);
        },
    );

    app.post(
        "/api/classes",
        requireTeacher,
        json(
            z.object({
                name: z.string().default(""),
                tutorialSlugs: z.array(z.string()).min(1, "Select at least one tutorial"),
                durationMinutes: z.number().positive().default(180),
            }),
        ),
        async (c) => {
            try {
                return c.json(await createClass({ teacherId: c.get("user").id, ...c.req.valid("json") }));
            } catch (err) {
                classLog.error({ err }, "creating a class failed");
                return c.json(
                    { error: err instanceof Error ? err.message : "failed to create class" },
                    400,
                );
            }
        },
    );

    app.get("/api/classes", requireTeacher, async (c) => {
        const user = c.get("user");
        return c.json(await listClassesForTeacher(user.id, isAdmin(user)));
    });

    app.get("/api/classes/:id", requireTeacher, withOwnedClass, async (c) =>
        c.json(await getClassDetail(c.get("class"))),
    );

    app.post("/api/classes/:id/end", requireTeacher, withOwnedClass, async (c) => {
        await endClass(c.get("class").id);
        return c.json({ ok: true });
    });

    app.post(
        "/api/classes/:id/extend",
        requireTeacher,
        withOwnedClass,
        json(z.object({ minutes: z.number().positive() })),
        async (c) => {
            const result = await extendClass(c.get("class").id, c.req.valid("json").minutes);
            if (!result) return c.json({ error: "class is not active" }, 409);
            return c.json({
                ok: true,
                expiresAt: result.class.expiresAt,
                clamped: result.clamped,
                maxDurationMinutes: result.maxDurationMinutes,
            });
        },
    );

    // Only gates the invite code; enrolled students are unaffected.
    app.post(
        "/api/classes/:id/join-open",
        requireTeacher,
        withOwnedClass,
        json(z.object({ open: z.boolean() })),
        async (c) => {
            const { open } = c.req.valid("json");
            await setClassJoinOpen(c.get("class").id, open);
            return c.json({ ok: true, joinOpen: open });
        },
    );

    app.post("/api/classes/:id/delete", requireTeacher, withOwnedClass, async (c) => {
        await deleteClass(c.get("class").id);
        return c.json({ ok: true });
    });
}
