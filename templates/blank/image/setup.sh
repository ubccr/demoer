#!/bin/sh
# demoer image runs this as root in a Debian machine, with the demo's image/ folder mounted read-only at /mnt/src.
set -eu

echo "==> Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends curl >/dev/null
