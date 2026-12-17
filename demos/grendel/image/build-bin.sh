#!/bin/sh
# Builds what setup.sh installs from bin/: Grendel for arm64, the nodes' boot image, and the patched OpenIPMI package.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
sh "$here/grendel/build.sh"
sh "$here/node/build.sh"
sh "$here/bmc/build-openipmi.sh"
