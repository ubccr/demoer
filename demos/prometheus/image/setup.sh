#!/bin/sh
# demoer image runs this as root in a Debian machine, with the demo's image/ folder mounted read-only at /mnt/src.
# Each line starting with "==> " begins a step that demoer image shows with its own spinner.
set -eu

src=/mnt/src
PROMETHEUS=3.17.0
PROMETHEUS_SHA256=149efa3659ecb9b656f49ed1c3f6527e5d069730a0f7f54e072afa8f2377ae04
NODE_EXPORTER=1.13.1
NODE_EXPORTER_SHA256=96d82b3b261803f89815b325601cbbc58f49cd8265617bfde1527211934bdd48
ALERTMANAGER=0.35.1
ALERTMANAGER_SHA256=780c75de6941bcb31f2663679d190c9b62a714f5de5fb1e449213b4240e1279c

echo "==> Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl jq socat stress-ng procps less >/dev/null

# Upstream releases: Debian 13's Prometheus is 2.53, with the old classic web UI rather than the current one the pages describe.
fetch() {
  name=$1 version=$2 sha256=$3
  tarball="$name-$version.linux-arm64.tar.gz"
  curl -sSfL -o "/tmp/$tarball" "https://github.com/prometheus/$name/releases/download/v$version/$tarball"
  echo "$sha256  /tmp/$tarball" | sha256sum -c --quiet
  tar -xzf "/tmp/$tarball" -C /tmp
  rm "/tmp/$tarball"
  echo "/tmp/${tarball%.tar.gz}"
}

echo "==> Downloading Prometheus $PROMETHEUS, node_exporter $NODE_EXPORTER and Alertmanager $ALERTMANAGER"
dir=$(fetch prometheus "$PROMETHEUS" "$PROMETHEUS_SHA256")
install -m 755 "$dir/prometheus" "$dir/promtool" /usr/local/bin/
dir=$(fetch node_exporter "$NODE_EXPORTER" "$NODE_EXPORTER_SHA256")
install -m 755 "$dir/node_exporter" /usr/local/bin/
dir=$(fetch alertmanager "$ALERTMANAGER" "$ALERTMANAGER_SHA256")
install -m 755 "$dir/alertmanager" "$dir/amtool" /usr/local/bin/
rm -rf /tmp/*.linux-arm64
prometheus --version | head -1

echo "==> Configuring"
useradd --system --no-create-home --shell /usr/sbin/nologin prometheus
# The visitor edits the configuration and the textfile metrics without sudo.
install -d -o user -g user /etc/prometheus /etc/prometheus/rules /etc/alertmanager /var/lib/node_exporter/textfile
install -m 644 -o user -g user "$src/etc/prometheus.yml" /etc/prometheus/prometheus.yml
install -m 644 -o user -g user "$src/etc/alertmanager.yml" /etc/alertmanager/alertmanager.yml
install -d -o prometheus -g prometheus /var/lib/prometheus /var/lib/alertmanager
install -d /etc/amtool
echo "alertmanager.url: http://localhost:9093" > /etc/amtool/config.yml
install -m 755 "$src/alert-receiver" /usr/local/bin/alert-receiver
echo "Notifications from Alertmanager appear here." > /var/log/alert-receiver.log
promtool check config /etc/prometheus/prometheus.yml
amtool check-config /etc/alertmanager/alertmanager.yml

cat > /etc/default/prometheus <<'EOF'
DAEMON=/usr/local/bin/prometheus
RUN_AS=prometheus
ARGS="--config.file=/etc/prometheus/prometheus.yml --storage.tsdb.path=/var/lib/prometheus --storage.tsdb.retention.time=7d --web.enable-lifecycle"
EOF
cat > /etc/default/node-exporter <<'EOF'
DAEMON=/usr/local/bin/node_exporter
RUN_AS=nobody
ARGS="--collector.textfile.directory=/var/lib/node_exporter/textfile"
EOF
cat > /etc/default/alertmanager <<'EOF'
DAEMON=/usr/local/bin/alertmanager
RUN_AS=prometheus
ARGS="--config.file=/etc/alertmanager/alertmanager.yml --storage.path=/var/lib/alertmanager --cluster.listen-address="
EOF
cat > /etc/default/alert-receiver <<'EOF'
DAEMON=/usr/bin/socat
RUN_AS=nobody
ARGS="TCP-LISTEN:5001,bind=127.0.0.1,fork,reuseaddr EXEC:/usr/local/bin/alert-receiver"
EOF

echo "==> Starting the services at boot"
for name in node-exporter alert-receiver alertmanager prometheus; do
  sed "s/@NAME@/$name/g" "$src/service.init" > "/etc/init.d/$name"
  chmod 755 "/etc/init.d/$name"
  update-rc.d "$name" defaults
done
