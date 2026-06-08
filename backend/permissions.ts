import { createAccessControl } from "better-auth/plugins/access"
import { defaultStatements, adminAc } from "better-auth/plugins/admin/access"

// Custom roles for the admin plugin. Defining them lets `setRole` accept our
// role strings (teacher / student) beyond the default admin / user.
// App authorization still uses the plain `role` string (canTeach/isStudent);
// only `admin` carries the plugin's administrative permissions.
export const ac = createAccessControl(defaultStatements)

export const roles = {
  admin: ac.newRole({ ...adminAc.statements }),
  teacher: ac.newRole({}),
  user: ac.newRole({}),
  student: ac.newRole({}),
}
