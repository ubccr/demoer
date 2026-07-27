#!/usr/bin/env bash
#
# Build the demoer backend into Node.js Single Executable Applications (SEA), one
# per target architecture.
#
# Pipeline:
#   1. build the frontend SPA (served as static files by the backend)
#   2. bundle the backend (TypeScript, ESM) into a single CommonJS file with esbuild
#   then, per target arch:
#   3. stage that arch's better-sqlite3 addon and generate a SEA blob embedding it
#   4. inject the blob into that arch's `node` binary with postject
#
# Cross-compilation: a Linux SEA is just a `node` binary with a data blob injected
# by postject (pure ELF manipulation — no execution), and the blob's only
# arch-specific part is the embedded better-sqlite3 addon. So we can target any
# linux arch from any linux host by fetching that arch's `node` (same version) and
# addon (same ABI). The host's own node/addon are used when target == host.
#
# Usage:
#   scripts/build-sea.sh [arch ...]     # default: host arch only
#   scripts/build-sea.sh amd64 arm64    # cross-build both
#
# Env:
#   SKIP_FRONTEND=1   reuse an existing frontend/dist instead of rebuilding it
#
# Output: build/demoer_linux_<arch>/demoer  (imported by GoReleaser, see .goreleaser.yaml)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

OS="linux"
BUILD_DIR="sea-build"
CACHE_DIR=".cache/sea"
FUSE="NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"

case "$(uname -m)" in
  x86_64) HOST_ARCH="amd64" ;;
  aarch64 | arm64) HOST_ARCH="arm64" ;;
  *) echo "ERROR: unsupported build host arch: $(uname -m)" >&2; exit 1 ;;
esac

# Targets: CLI args, else host arch only.
TARGETS=("$@")
if [[ ${#TARGETS[@]} -eq 0 ]]; then
  TARGETS=("$HOST_ARCH")
fi

# Versions that pin the cross-download URLs. Read dynamically so a node upgrade or
# a better-sqlite3 bump just works.
NODE_VERSION="$(node -e 'process.stdout.write(process.version)')"                                  # vX.Y.Z
NODE_ABI="$(node -e 'process.stdout.write(process.versions.modules)')"                             # e.g. 137
BSQLITE_VERSION="$(node -e "process.stdout.write(require('$ROOT/backend/node_modules/better-sqlite3/package.json').version)")"

# demoer arch -> Node's dist/arch naming.
node_arch() {
  case "$1" in
    amd64) echo "x64" ;;
    arm64) echo "arm64" ;;
    *) echo "ERROR: unsupported target arch: $1" >&2; return 1 ;;
  esac
}

# Print the path to a `node` binary for the target arch (host node, or downloaded).
ensure_node() {
  local arch="$1" narch
  narch="$(node_arch "$arch")"
  if [[ "$arch" == "$HOST_ARCH" ]]; then
    node -e 'process.stdout.write(process.execPath)'
    return
  fi
  local dir="$CACHE_DIR/node-${NODE_VERSION}-${narch}"
  local bin="$dir/node"
  if [[ ! -f "$bin" ]]; then
    local url="https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-${narch}.tar.xz"
    echo "    fetching node ${NODE_VERSION} (${narch})" >&2
    mkdir -p "$dir"
    # Extract just the node binary.
    curl -fsSL "$url" | tar -xJ -C "$dir" --strip-components=2 \
      "node-${NODE_VERSION}-linux-${narch}/bin/node"
  fi
  echo "$bin"
}

# Print the path to a better_sqlite3.node addon for the target arch.
ensure_addon() {
  local arch="$1" narch
  narch="$(node_arch "$arch")"
  if [[ "$arch" == "$HOST_ARCH" ]]; then
    echo "$ROOT/backend/node_modules/better-sqlite3/build/Release/better_sqlite3.node"
    return
  fi
  local dir="$CACHE_DIR/bsqlite-${narch}-abi${NODE_ABI}"
  local addon="$dir/better_sqlite3.node"
  if [[ ! -f "$addon" ]]; then
    local url="https://github.com/WiseLibs/better-sqlite3/releases/download/v${BSQLITE_VERSION}/better-sqlite3-v${BSQLITE_VERSION}-node-v${NODE_ABI}-linux-${narch}.tar.gz"
    echo "    fetching better-sqlite3 addon v${BSQLITE_VERSION} (node-v${NODE_ABI}-linux-${narch})" >&2
    mkdir -p "$dir"
    curl -fsSL "$url" | tar -xz -C "$dir" --strip-components=2 \
      "build/Release/better_sqlite3.node"
  fi
  echo "$addon"
}

echo "==> Targets: ${TARGETS[*]}  (host: ${HOST_ARCH}, node ${NODE_VERSION} abi ${NODE_ABI}, better-sqlite3 ${BSQLITE_VERSION})"

echo "==> Cleaning previous build"
rm -rf "$BUILD_DIR" build/demoer_linux_*
mkdir -p "$BUILD_DIR"

if [[ "${SKIP_FRONTEND:-0}" != "1" ]]; then
  echo "==> Building frontend"
  pnpm --dir frontend install --frozen-lockfile
  pnpm --dir frontend build
fi

echo "==> Installing backend dependencies"
pnpm --dir backend install --frozen-lockfile

echo "==> Bundling backend with esbuild (arch-independent)"
# Config + rationale (externals, dialect stubs) live in backend/esbuild.config.mjs.
# Run from backend/ so `import "esbuild"` and the "index.ts" entry both resolve.
( cd backend && node esbuild.config.mjs "$ROOT/$BUILD_DIR/bundle.cjs" )

for ARCH in "${TARGETS[@]}"; do
  OUT_DIR="build/demoer_${OS}_${ARCH}"
  echo "==> [${ARCH}] Building SEA"
  mkdir -p "$OUT_DIR"

  ADDON_SRC="$(ensure_addon "$ARCH")"
  NODE_BIN="$(ensure_node "$ARCH")"

  # Stage this arch's addon where sea-config.json expects it, then (re)generate the
  # blob so it embeds the right one.
  cp "$ADDON_SRC" "$BUILD_DIR/better_sqlite3.node"
  echo "    generating SEA blob"
  node --experimental-sea-config sea-config.json >/dev/null

  echo "    injecting into node (${ARCH})"
  cp "$NODE_BIN" "$OUT_DIR/demoer"
  chmod u+w "$OUT_DIR/demoer"
  # Absolute paths: `pnpm --dir backend exec` runs with cwd=backend/.
  pnpm --dir backend exec postject "$ROOT/$OUT_DIR/demoer" NODE_SEA_BLOB "$ROOT/$BUILD_DIR/sea-prep.blob" \
    --sentinel-fuse "$FUSE" >/dev/null

  echo "    done: $OUT_DIR/demoer  ($(file -b "$OUT_DIR/demoer" | cut -d, -f1-2))"
done

echo "==> All targets built"
ls -lh build/demoer_linux_*/demoer
