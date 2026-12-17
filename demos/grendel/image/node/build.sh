#!/bin/sh
# Builds the boot image Grendel serves to the QEMU nodes, a minimal x86_64 kernel and a busybox initramfs, into demos/grendel/image/bin/node/.
# The kernel is cut down to what the node needs because the node runs in QEMU, which itself runs under unkernel's emulation.
set -eu

KERNEL=6.12.120
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../bin/node"
mkdir -p "$out"

docker run --rm -i -v "$here:/src:ro" -v "$out:/out" -e KERNEL="$KERNEL" -e OWNER="$(id -u):$(id -g)" debian:trixie sh -eu <<'EOF'
dpkg --add-architecture amd64
apt-get update -qq
apt-get install -qq -y --no-install-recommends gcc libc6-dev gcc-x86-64-linux-gnu make flex bison bc libelf-dev lz4 cpio curl ca-certificates xz-utils >/dev/null
cd /tmp
apt-get download -qq busybox-static:amd64
dpkg-deb -x busybox-static_*_amd64.deb bb

curl -sSfL "https://cdn.kernel.org/pub/linux/kernel/v${KERNEL%%.*}.x/linux-$KERNEL.tar.xz" | tar -xJ
cd "linux-$KERNEL"
export ARCH=x86_64 CROSS_COMPILE=x86_64-linux-gnu-
make -s tinyconfig
./scripts/config \
  -e 64BIT -e PRINTK -e TTY -e SERIAL_8250 -e SERIAL_8250_CONSOLE \
  -e BLK_DEV_INITRD -e RD_GZIP -e BINFMT_ELF -e BINFMT_SCRIPT \
  -e PROC_FS -e SYSFS -e DEVTMPFS -e DEVTMPFS_MOUNT -e TMPFS -e FUTEX -e POSIX_TIMERS -e MULTIUSER \
  -e NET -e INET -e PACKET -e UNIX -e NETDEVICES -e ETHERNET -e NET_CORE \
  -e PCI -e VIRTIO_MENU -e VIRTIO_PCI -e VIRTIO_NET -e ACPI \
  -d KERNEL_GZIP -e KERNEL_LZ4
make -s olddefconfig
make -s -j"$(nproc)" bzImage
cp arch/x86/boot/bzImage /out/vmlinuz

mkdir -p /tmp/root/bin /tmp/root/etc /tmp/root/proc /tmp/root/sys /tmp/root/dev /tmp/root/tmp /tmp/root/root
cp /tmp/bb/usr/bin/busybox /tmp/root/bin/busybox
ln -s busybox /tmp/root/bin/sh
install -m 755 /src/init /tmp/root/init
install -m 755 /src/udhcpc.script /tmp/root/etc/udhcpc.script
echo 'export PS1="\h:\w# "' > /tmp/root/etc/profile
printf '%s\n' '::respawn:-/bin/cttyhack /bin/sh -l' '::ctrlaltdel:/bin/reboot' > /tmp/root/etc/inittab
(cd /tmp/root && find . | cpio -o -H newc --quiet | gzip -9) > /out/initramfs.img
echo "$KERNEL" > /out/VERSION
chown -R "$OWNER" /out
EOF
ls -l "$out"
