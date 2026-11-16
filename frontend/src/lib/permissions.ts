import { createAccessControl } from "better-auth/plugins/access"
import { defaultStatements, adminAc } from "better-auth/plugins/admin/access"

// Mirrors backend/permissions.ts.
export const ac = createAccessControl(defaultStatements)

export const roles = {
  admin: ac.newRole({ ...adminAc.statements }),
  teacher: ac.newRole({}),
  user: ac.newRole({}),
  student: ac.newRole({}),
}
