#!/bin/sh
# demoer image runs this as root in a Debian machine, with the demo's image/ folder mounted read-only at /mnt/src.
# Each line starting with "==> " begins a step that demoer image shows with its own spinner.
set -eu

# Package scripts would start their services in the build VM; they start when the demo boots instead.
printf '#!/bin/sh\nexit 101\n' >/usr/sbin/policy-rc.d
chmod 755 /usr/sbin/policy-rc.d

echo "==> Installing nginx"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends nginx-light curl

echo "==> Configuring the site"
# The unkernel kernel has no IPv6, and nginx refuses to start when a listen socket fails.
sed -i '/listen \[::\]/d' /etc/nginx/sites-available/default
nginx -t
install -m 644 /mnt/src/index.html /var/www/html/index.html
rm -f /var/www/html/index.nginx-debian.html
chown -R user:user /var/www/html
usermod -aG adm user

echo "==> Starting nginx at boot"
update-rc.d nginx defaults
rm /usr/sbin/policy-rc.d
