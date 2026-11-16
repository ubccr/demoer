import type { App } from "../http/context.js";
import { isAdmin } from "../auth.js";
import { logger } from "../debug.js";
import { getRecentEvents } from "../events.js";
import { getContainerLogs, getDemoerContainerInfo } from "../sessions/docker.js";
import { getStatus } from "../sessions/status.js";

// Admin user management is provided by the better-auth admin plugin under /api/auth/admin/* (list-users, set-role, ban-user, unban-user, impersonate, …).

export function registerAdminRoutes(app: App): void {
    app.get("/api/status", async (c) => {
        if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403);
        try {
            return c.json(await getStatus());
        } catch (err) {
            logger.error({ err }, "GET /api/status FAILED");
            return c.json({ error: "failed to load status" }, 500);
        }
    });

    app.get("/api/events", async (c) => {
        if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403);
        try {
            return c.json({ events: await getRecentEvents(), generatedAt: Date.now() });
        } catch (err) {
            logger.error({ err }, "GET /api/events FAILED");
            return c.json({ error: "failed to load events" }, 500);
        }
    });

    // Restricted to demoer-labeled containers so it cannot read other host containers.
    app.get("/api/containers/:id/logs", async (c) => {
        if (!isAdmin(c.get("user"))) return c.json({ error: "forbidden" }, 403);
        const id = c.req.param("id");
        const meta = await getDemoerContainerInfo(id);
        if (!meta) return c.json({ error: "not found" }, 404);
        try {
            const requested = Number(c.req.query("tail"));
            const tail = Number.isFinite(requested)
                ? Math.min(Math.max(Math.round(requested), 1), 5000)
                : 500;
            const logs = await getContainerLogs(id, tail);
            return c.json({ logs, name: meta.name, service: meta.service });
        } catch (err) {
            logger.error({ err, id }, "GET /api/containers/:id/logs FAILED");
            return c.json({ error: "failed to load logs" }, 500);
        }
    });
}
