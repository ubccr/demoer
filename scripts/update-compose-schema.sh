#!/usr/bin/env bash
# Refresh the vendored Compose specification schema.
#
# Run this by hand. It is deliberately not part of `pnpm build`,
# scripts/build-sea.sh, or CI: a build that reaches the network cannot run in an
# air-gapped environment and cannot be reproduced from a clean checkout.
#
# It writes the new file and prints the diff. Read the diff, update the commit
# hash and date in src/lib/schemas/SOURCE.md, then commit.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="$repo_root/frontend/src/lib/schemas/compose-spec.json"
licence="$repo_root/frontend/src/lib/schemas/compose-spec.LICENSE"

raw="https://raw.githubusercontent.com/compose-spec/compose-spec/main"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Fetching the schema from $raw ..."
curl -fsSL -o "$tmp/compose-spec.json" "$raw/schema/compose-spec.json"
curl -fsSL -o "$tmp/compose-spec.LICENSE" "$raw/LICENSE"

# Refuse to install anything that is not parseable, or the editor would break.
python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$tmp/compose-spec.json"

sha="$(curl -fsSL https://api.github.com/repos/compose-spec/compose-spec/commits/main |
       python3 -c 'import sys,json; print(json.load(sys.stdin)["sha"])')"

if diff -q "$dest" "$tmp/compose-spec.json" >/dev/null 2>&1; then
  echo "Already up to date (upstream commit $sha)."
  exit 0
fi

diff -u "$dest" "$tmp/compose-spec.json" || true

cp "$tmp/compose-spec.json" "$dest"
cp "$tmp/compose-spec.LICENSE" "$licence"

cat <<EOF

Updated $dest
Upstream commit: $sha
Date:            $(date -u +%Y-%m-%d)

Now update the commit hash and date in
frontend/src/lib/schemas/SOURCE.md, then commit.
EOF
