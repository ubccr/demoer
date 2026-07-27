#!/bin/sh
# Runs after the package is removed. Reload systemd so the dropped unit is
# forgotten. The demoer user and /var/lib/demoer (DB + content) are intentionally
# left in place so an accidental removal doesn't destroy data.
set -e

if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload || true
fi
