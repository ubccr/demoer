import { createAccessControl } from "better-auth/plugins/access"
import { defaultStatements, adminAc } from "better-auth/plugins/admin/access"

// A copy of backend/src/permissions.ts, not a shared module: it imports better-auth, which resolves only from inside a package directory.
export const ac = createAccessControl(defaultStatements)

export const roles = {
  admin: ac.newRole({ ...adminAc.statements }),
  teacher: ac.newRole({}),
  user: ac.newRole({}),
  student: ac.newRole({}),
}
