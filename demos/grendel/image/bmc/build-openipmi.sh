#!/bin/sh
# Rebuilds Debian's openipmi package for arm64 with sol-reset-ack.patch into demos/grendel/image/bin/openipmi/, which demos/grendel/image/setup.sh installs in place of the archive's.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
out="$here/../bin/openipmi"
mkdir -p "$out"

docker run --rm -i --platform linux/arm64 -e OWNER="$(id -u):$(id -g)" -v "$here:/in:ro" -v "$out:/out" debian:trixie sh -eu <<'EOF'
export DEBIAN_FRONTEND=noninteractive
sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources
apt-get update -qq
apt-get install -y -qq --no-install-recommends dpkg-dev devscripts quilt >/dev/null
apt-get build-dep -y -qq openipmi >/dev/null
cd /tmp && apt-get source -qq openipmi >/dev/null 2>&1
cd openipmi-*/
cp /in/sol-reset-ack.patch debian/patches/
echo sol-reset-ack.patch >> debian/patches/series
DEBEMAIL=demo@localhost dch --local +demo "Reset SOL packet acknowledgement state on payload activation."
DEB_BUILD_OPTIONS="nocheck parallel=$(nproc)" dpkg-buildpackage -b -uc -us >/tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
cp ../openipmi_*.deb ../libopenipmi0t64_*.deb /out/
chown -R "$OWNER" /out
EOF
ls "$out"
