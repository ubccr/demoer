#!/bin/sh
# Builds linux/arm64 grendeld and grendel into demos/grendel/image/bin/; Grendel's releases ship amd64 only.
# Needs Go, git, pnpm, a C compiler with a static libc for arm64 (grendeld links SQLite through cgo), and Docker for the iPXE firmware.
set -eu

BRANCH=v0.3.0
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../bin"
src=$(mktemp -d)
trap 'rm -rf "$src"' EXIT

git -c advice.detachedHead=false clone -q --depth 1 --branch "$BRANCH" https://github.com/ubccr/grendel "$src"
version="0.3.0-dev+$(git -C "$src" rev-parse --short HEAD)"
mkdir -p "$out"
cd "$src"

# The pxe build tag embeds the iPXE binaries Grendel answers PXE requests with, so they are built first from Grendel's pinned iPXE submodule.
git submodule update -q --init --depth 1 internal/firmware/ipxe
docker run --rm -i -v "$src/internal/firmware:/fw" debian:trixie sh -eu < "$here/build-ipxe.sh"

# The web UI is not committed upstream; without this step grendeld embeds only a placeholder page at /ui.
pnpm --dir internal/frontend install --frozen-lockfile --silent
pnpm --dir internal/frontend build >/dev/null

export GOOS=linux GOARCH=arm64 GOTOOLCHAIN=local
ldflags="-s -w -X github.com/ubccr/grendel/internal/version.Version=$version"
CGO_ENABLED=1 go build -tags 'pxe sqlite_omit_load_extension osusergo netgo' -ldflags "$ldflags -extldflags=-static" -o "$out/grendeld" ./cmd/grendeld
CGO_ENABLED=0 go build -tags 'osusergo netgo' -ldflags "$ldflags" -o "$out/grendel" ./cmd/grendel
echo "$version" > "$out/VERSION"
