import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import * as schema from "./schema.js"
import { resolveNativeBinding } from "../sea-native.js"

const DB_PATH = process.env.DATABASE_URL || "./demoer.db"

// In a packaged single executable, hand better-sqlite3 the addon we extract and
// load from the SEA blob; in dev this is undefined and the addon loads normally.
// The types only model nativeBinding as a string path, but the runtime also
// accepts a pre-loaded addon object (database.js), which is what we pass.
const nativeBinding = resolveNativeBinding()
const sqlite = new Database(
  DB_PATH,
  nativeBinding
    ? ({ nativeBinding } as unknown as ConstructorParameters<typeof Database>[1])
    : {},
)
sqlite.pragma("journal_mode = WAL")
sqlite.pragma("foreign_keys = ON")

export const db = drizzle(sqlite, { schema })
export { schema }
