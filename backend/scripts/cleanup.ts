// Dev/admin cleanup: tear down all demoer Docker projects and/or wipe live
// session rows from the DB. Run via the package.json `cleanup*` scripts.
//
//   pnpm cleanup              # both: remove demoer containers AND wipe DB sessions
//   pnpm cleanup:containers   # only remove demoer containers/networks/volumes
//   pnpm cleanup:db           # only delete live_session rows
//
// Intended to be run while the backend is stopped. If it's running, restart it
// afterward so its in-memory session map is rebuilt from the now-clean state.
import { db, schema } from "../db/index.js"
import { listDemoerSessionIds, removeDemoerProject } from "../docker.js"

const { liveSession } = schema

const flags = new Set(process.argv.slice(2))
// With no flags, do everything; a flag scopes the run to that step.
const doContainers = flags.size === 0 || flags.has("--containers")
const doDb = flags.size === 0 || flags.has("--db")

async function wipeContainers(): Promise<void> {
  const ids = await listDemoerSessionIds()
  if (ids.size === 0) {
    console.log("Containers: no demoer projects found.")
    return
  }
  console.log(`Containers: removing ${ids.size} demoer project(s) (containers + networks + volumes)…`)
  let ok = 0
  for (const id of ids) {
    try {
      await removeDemoerProject(id)
      ok++
      console.log(`  ✓ demoer-${id}`)
    } catch (err) {
      console.error(`  ✗ demoer-${id}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  console.log(`Containers: removed ${ok}/${ids.size} project(s).`)
}

async function wipeDb(): Promise<void> {
  const deleted = await db.delete(liveSession).returning({ id: liveSession.id })
  console.log(`DB: deleted ${deleted.length} live_session row(s).`)
  // tutorial_session history is left intact; the backend's startup reconcile
  // (closeStaleOpenTutorialSessions) closes any now-orphaned open rows.
}

if (doContainers) await wipeContainers()
if (doDb) await wipeDb()
console.log("Cleanup complete.")
process.exit(0)
