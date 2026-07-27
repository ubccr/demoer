#!/bin/sh
# Runs before the package is removed. Stop/disable only on a real uninstall, not
# on an upgrade. Argument convention differs by packager:
#   deb: $1 = "remove" (uninstall) | "upgrade"
#   rpm: $1 = 0 (uninstall) | 1 (upgrade)
set -e

if [ "$1" = "remove" ] || [ "$1" = "0" ] || [ "$1" = "purge" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    systemctl disable --now demoer.service || true
  fi
fi
