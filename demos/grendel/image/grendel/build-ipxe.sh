# Runs in a Debian container with Grendel's internal/firmware mounted at /fw, and leaves the binaries the pxe build tag embeds in /fw/bin.
apt-get update -qq
apt-get install -qq -y --no-install-recommends gcc libc6-dev gcc-x86-64-linux-gnu binutils-x86-64-linux-gnu make perl liblzma-dev xz-utils >/dev/null 2>&1
cd /fw/ipxe/src
# The same options as upstream's internal/firmware/Makefile, plus the serial console, which is the only screen the QEMU nodes have.
for cmd in VLAN_CMD DIGEST_CMD NSLOOKUP_CMD PING_CMD NTP_CMD; do
  sed -i "/^\/\/#define $cmd/s/^\/\///" config/general.h
done
sed -i '/^\/\/#define\tCONSOLE_SERIAL/s/^\/\///' config/console.h
make -s -j"$(nproc)" CROSS=x86_64-linux-gnu- EMBED=../../boot.ipxe \
  bin/ipxe.pxe bin/undionly.kpxe bin-x86_64-efi/ipxe.efi bin-x86_64-efi/snponly.efi bin-i386-efi/ipxe.efi >/dev/null
make -s -j"$(nproc)" EMBED=../../boot.ipxe bin-arm64-efi/snponly.efi >/dev/null
mkdir -p /fw/bin
cp bin/ipxe.pxe bin/undionly.kpxe /fw/bin/
cp bin-x86_64-efi/ipxe.efi /fw/bin/ipxe-x86_64.efi
cp bin-x86_64-efi/snponly.efi /fw/bin/snponly-x86_64.efi
cp bin-i386-efi/ipxe.efi /fw/bin/ipxe-i386.efi
cp bin-arm64-efi/snponly.efi /fw/bin/snponly-arm64.efi
chmod -R a+rwX /fw
