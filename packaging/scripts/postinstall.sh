#!/bin/sh
# Runs after the deb/rpm is unpacked, on install and upgrade.
set -e

# System account the service runs as. useradd (shadow-utils) exists on both
# Debian- and RHEL-family systems.
if ! getent passwd demoer >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/demoer --shell /usr/sbin/nologin demoer || true
fi

# demoer talks to the Docker daemon socket, which requires the docker group.
if getent group docker >/dev/null 2>&1; then
  usermod -aG docker demoer || true
fi

# State directories (DB + tutorial content).
mkdir -p /var/lib/demoer/content
chown -R demoer:demoer /var/lib/demoer

# Lock down the config (it holds the auth secret).
if [ -f /etc/demoer/demoer.env ]; then
  chown root:demoer /etc/demoer/demoer.env || true
  chmod 640 /etc/demoer/demoer.env || true

  # First-install convenience: fill an empty BETTER_AUTH_SECRET with a random one
  # so the service starts without manual setup. Never overwrites an existing value.
  if grep -q '^BETTER_AUTH_SECRET=$' /etc/demoer/demoer.env; then
    secret=$(head -c 32 /dev/urandom | base64 | tr -d '\n/+=' | cut -c1-43)
    sed -i "s|^BETTER_AUTH_SECRET=\$|BETTER_AUTH_SECRET=${secret}|" /etc/demoer/demoer.env
  fi
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload || true
  systemctl enable demoer.service || true
fi

echo "demoer installed. Review /etc/demoer/demoer.env, add tutorials to"
echo "/var/lib/demoer/content, then start it with:  systemctl start demoer"
