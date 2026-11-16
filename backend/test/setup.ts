import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"

// Set before anything imports tutorials.ts, which reads CONTENT_DIR when it loads.
const contentDir = mkdtempSync(join(tmpdir(), "demoer-test-"))
process.env.CONTENT_DIR = contentDir

/** A tutorial that exists only on disk, as an operator would add one. */
function writeDiskTutorial(slug: string, title: string): void {
  const dir = join(contentDir, slug)
  mkdirSync(join(dir, "container"), { recursive: true })
  mkdirSync(join(dir, "tutorial"), { recursive: true })
  writeFileSync(join(dir, "config.yml"), `title: ${title}\ndifficulty: beginner\ntags: [disk]\nprimary: shell\n`)
  writeFileSync(
    join(dir, "container", "docker-compose.yml"),
    "services:\n  shell:\n    image: alpine:3.21\n    tty: true\n  helper:\n    image: alpine:3.21\n    tty: true\n",
  )
  writeFileSync(join(dir, "tutorial", "1.md"), "# One\n")
  writeFileSync(join(dir, "tutorial", "2.md"), "# Two\n")
}

writeDiskTutorial("disk-one", "Disk One")
writeDiskTutorial("disk-two", "Disk Two")
// Ignored: the name breaks the slug rule.
writeDiskTutorial("Bad_Name", "Ignored")

const { db } = await import("../src/db/index.js")
migrate(db, { migrationsFolder: "./db/migrations" })
