import type { App } from "../http/context.js";
import { canTeach, isAdmin } from "../../../shared/roles.js";
import { getActiveEnrollmentForUser } from "../classes.js";
import { COMPOSE_EDITING_ENABLED, LIMITS } from "./authoring.js";

export function registerMeRoutes(app: App): void {
    app.get("/api/me", async (c) => {
        const user = c.get("user");
        if (!user) return c.json({ user: null }, 200);
        const enrollment = await getActiveEnrollmentForUser(user.id);
        return c.json({
            user: {
                id: user.id,
                name: user.name,
                role: user.role ?? "user",
                isAnonymous: user.isAnonymous ?? false,
            },
            activeClass: enrollment
                ? {
                      id: enrollment.class.id,
                      name: enrollment.class.name,
                      expiresAt: enrollment.class.expiresAt,
                      displayName: enrollment.enrollment.displayName,
                  }
                : null,
            // Only so the client can hide what it should not offer; every route enforces its own rules.
            capabilities: {
                canAuthor: canTeach(user),
                canEditCompose: canTeach(user) && COMPOSE_EDITING_ENABLED,
                // Saving past a lint error is the admin-only part, not the editing.
                canOverrideComposeLint: isAdmin(user) && COMPOSE_EDITING_ENABLED,
                composeEditingEnabled: COMPOSE_EDITING_ENABLED,
                limits: LIMITS,
            },
        });
    });
}
