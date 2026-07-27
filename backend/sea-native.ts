import { createHash } from "node:crypto"
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import { join } from "node:path"
import { getRawAsset, isSea } from "node:sea"

// Native-addon plumbing for the packaged single executable.
//
// better-sqlite3 ships a compiled `.node` addon, and a native module cannot be
// embedded in the SEA blob — the OS loader has to dlopen a real file on disk.
// So the build embeds `better_sqlite3.node` as a SEA *asset* (see sea-config.json)
// and, on first run, this materialises it to a cache dir and loads it.
//
// Two SEA-specific details:
//   - The SEA's built-in require() only loads built-in modules, so we load the
//     extracted addon with a createRequire() anchored at the executable instead.
//   - We hand better-sqlite3 the loaded addon *object* (its `nativeBinding`
//     accepts one) rather than a path, so it never runs its own require() —
//     which would hit the same SEA limitation (ERR_UNKNOWN_BUILTIN_MODULE).
//
// The cache dir is keyed by a hash of the addon bytes so a `demoer` upgrade that
// bundles a newer addon never reuses the stale file. When not running as a SEA
// (dev / `tsx` / source runs) this returns undefined and better-sqlite3 resolves
// the addon from node_modules as normal.

const ASSET_NAME = "better_sqlite3.node"

export function resolveNativeBinding(): unknown {
  if (!isSea()) return undefined

  const raw = Buffer.from(getRawAsset(ASSET_NAME))
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 16)
  const dir = join(os.tmpdir(), `demoer-native-${hash}`)
  const dest = join(dir, ASSET_NAME)

  if (!existsSync(dest)) {
    mkdirSync(dir, { recursive: true })
    // Write to a unique temp name then rename, so a crash mid-write (or two
    // processes starting at once) can't leave a truncated addon that a later
    // run would happily try to dlopen.
    const tmp = `${dest}.${process.pid}.tmp`
    writeFileSync(tmp, raw)
    renameSync(tmp, dest)
  }

  const requireFromExe = createRequire(process.execPath)
  return requireFromExe(dest)
}
