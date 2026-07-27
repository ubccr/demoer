#!/usr/bin/env bash
#
# GoReleaser build-tool shim.
#
# GoReleaser's OSS edition has no "prebuilt" builder (it's Pro-only), and its
# `node` builder needs Node >= 25.5. demoer builds its Single Executable
# Application itself (scripts/build-sea.sh, run from the `before` hook), so this
# shim stands in for the build tool: GoReleaser invokes it like a Go compiler
# (`... build -o <path> ...`) and we copy the already-built SEA to <path>.
#
# Wired via `builds[].tool` in .goreleaser.yaml.
set -euo pipefail

case "${1:-}" in
  build)
    out=""
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        -o) out="${2:-}"; shift 2 ;;
        *) shift ;;
      esac
    done
    if [ -z "$out" ]; then
      echo "goreleaser-import-sea: no -o output path in build args" >&2
      exit 1
    fi
    src="build/demoer_linux_${GOARCH:-amd64}/demoer"
    if [ ! -f "$src" ]; then
      echo "goreleaser-import-sea: prebuilt binary not found: $src" >&2
      echo "  (the 'before' hook runs scripts/build-sea.sh to produce it)" >&2
      exit 1
    fi
    mkdir -p "$(dirname "$out")"
    cp "$src" "$out"
    ;;
  # GoReleaser may probe the toolchain; give it plausible, harmless answers.
  version) echo "go version go1.22.0 linux/${GOARCH:-amd64}" ;;
  env | *) exit 0 ;;
esac
