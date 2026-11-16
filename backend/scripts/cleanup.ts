// Run while the backend is stopped, or restart it afterwards so its in-memory session map is rebuilt.
import { db, schema } from "../src/db/index.js"
import { listDemoerSessionIds, removeDemoerProject } from "../src/sessions/docker.js"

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
  // tutorial_session history is left intact; the backend's startup reconcile (closeStaleOpenTutorialSessions) closes any now-orphaned open rows.
}

if (doContainers) await wipeContainers()
if (doDb) await wipeDb()
console.log("Cleanup complete.")
process.exit(0)
