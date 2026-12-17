#!/bin/sh
# Runs as root inside the unkernel Debian guest (pnpm run image grendel), with demos/grendel/image mounted read-only at /mnt/src.
set -eu

src=/mnt/src
sock=/var/lib/grendel/grendel-api.socket
MOCKUP_COMMIT=23d21f9a3610f6b6fbb71ffc941296b159a524d2
MULTIPART_WHEEL=https://files.pythonhosted.org/packages/8b/a9/a8f257bcf66186425704c2006a049414a4ba829aaff10518c0870b1f5987/multipart-2.0.2-py3-none-any.whl
MULTIPART_SHA256=5b1f83e45cf3c77a1df208c2ef4bab91c3bc315cee916497ef6f21056b19483d

step() { echo "==> $*"; }

step "binaries"
for f in grendeld grendel VERSION node/vmlinuz node/initramfs.img; do
  [ -f "$src/bin/$f" ] || { echo "missing demos/grendel/image/bin/$f: run sh demos/grendel/image/build-bin.sh first" >&2; exit 1; }
done
ls "$src"/bin/openipmi/openipmi_*.deb >/dev/null 2>&1 || { echo "missing demos/grendel/image/bin/openipmi: run sh demos/grendel/image/build-bin.sh first" >&2; exit 1; }
install -m 755 "$src/bin/grendeld" "$src/bin/grendel" /usr/local/bin/
cat "$src/bin/VERSION"

step "packages: QEMU for the nodes, Python and OpenIPMI for their BMCs"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends qemu-system-x86 ipxe-qemu socat python3 unzip ipmitool "$src"/bin/openipmi/*.deb >/dev/null
dpkg-query -W -f '${Package} ${Version}\n' openipmi

step "Redfish mockup server (DMTF Redfish-Mockup-Server ${MOCKUP_COMMIT%"${MOCKUP_COMMIT#???????}"})"
mkdir -p /opt/redfish-mockup-server
curl -sSfL "https://github.com/DMTF/Redfish-Mockup-Server/archive/$MOCKUP_COMMIT.tar.gz" | tar -xz --strip-components=1 -C /opt/redfish-mockup-server
curl -sSfL -o /tmp/multipart.whl "$MULTIPART_WHEEL"
echo "$MULTIPART_SHA256  /tmp/multipart.whl" | sha256sum -c --quiet
unzip -q -o /tmp/multipart.whl -d /opt/redfish-mockup-server
rm /tmp/multipart.whl

step "demo files"
groupadd --system grendel 2>/dev/null || true
usermod -aG grendel user
mkdir -p /etc/grendel /etc/grendel-demo/ipmi /var/lib/grendel/db /var/lib/grendel/images /var/lib/grendel/repo /var/lib/grendel/templates
install -m 644 "$src/grendel/grendel.toml" /etc/grendel/grendel.toml
install -D -m 644 "$src/bmc/bmc.py" /usr/local/lib/grendel-demo/bmc.py
install -m 755 "$src/node/node-vm" /usr/local/sbin/node-vm
install -m 644 "$src/bin/node/vmlinuz" /var/lib/grendel/images/demo-vmlinuz
install -m 644 "$src/bin/node/initramfs.img" /var/lib/grendel/images/demo-initramfs.img
install -m 755 "$src/grendel/grendel.init" /etc/init.d/grendel
install -m 755 "$src/bmc/bmc.init" /etc/init.d/grendel-bmc
update-rc.d grendel defaults >/dev/null
update-rc.d grendel-bmc defaults >/dev/null
# The openipmi package's own init script loads kernel IPMI drivers, which this kernel lacks; the BMCs are ipmi_sim instead.
update-rc.d -f openipmi remove >/dev/null

# One line per node, "name boot-mac bmc-address", read by node-vm, bmc.py and the init scripts.
python3 - "$src/grendel/nodes.json" > /etc/grendel-demo/nodes.tsv <<'EOF'
import json, sys
for node in json.load(open(sys.argv[1])):
    boot = next(nic for nic in node["interfaces"] if not nic.get("bmc"))
    bmc = next(nic for nic in node["interfaces"] if nic.get("bmc"))
    print(node["name"], boot["mac"], bmc["ip"].split("/")[0])
EOF

# An ipmi_sim config per node. Its Serial-over-LAN connects to port 9100+n, where node-vm puts the node's serial port; the serial lines are unused but required.
awk '{ print $1, $3, NR }' /etc/grendel-demo/nodes.tsv | while read -r node bmc n; do
  cat > "/etc/grendel-demo/ipmi/$node.conf" <<EOF
name "$node"
set_working_mc 0x20
  startlan 1
    addr $bmc 623
    priv_limit admin
    allowed_auths_callback none md2 md5 straight
    allowed_auths_user none md2 md5 straight
    allowed_auths_operator none md2 md5 straight
    allowed_auths_admin none md2 md5 straight
    guid $(printf '%s' "$node" | md5sum | cut -c1-32)
  endlan
  serial 15 127.0.0.1 $((9300 + n)) codec VM
  sol "tcp:127.0.0.1:$((9100 + n))" 115200
  user 2 true "admin" "admin" admin 10 none md2 md5 straight
# ipmi_sim 2.0.37 silently skips opening its LAN port unless a second MC follows, as in Debian's sample lan.conf; ipmisim1.emu defines 0x30.
set_working_mc 0x30
  serial 15 127.0.0.1 $((9500 + n)) codec VM
EOF
done

step "Grendel: admin user, settings, images and nodes"
/etc/init.d/grendel start
i=0
until [ -S "$sock" ]; do
  i=$((i + 1))
  [ "$i" -le 120 ] || { cat /var/log/grendel-demo.log >&2; exit 1; }
  sleep 0.5
done
# The first user Grendel stores becomes its admin.
curl -sf --unix-socket "$sock" -X POST -H 'content-type: application/json' -d '{"username":"admin","password":"admin1234"}' http://localhost/v1/users
echo
# The CLI's output goes through cat because on a terminal it stalls for several seconds before exiting.
grendel config set bmc.scheme=http | cat
grendel image import "$src/grendel/images.json"
grendel node import "$src/grendel/nodes.json"
grendel node list | cat
/etc/init.d/grendel stop
step "done"
