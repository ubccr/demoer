import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { db } from "./index.js"

// Applies any pending migrations from db/migrations. Run via `pnpm db:migrate`.
migrate(db, { migrationsFolder: "./db/migrations" })
console.log("migrations applied")
