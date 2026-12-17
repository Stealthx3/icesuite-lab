#!/usr/bin/env bash
# build-deb.sh — build the IceSuite QEMU as a Debian package (lab plan, layer 3). GPL-2.0-or-later.
# Runs inside a clean lab guest (`icesuite lab qemu build` makes one and destroys it after), never on a host.
# Upstream QEMU, pinned by version and checksum, plus the devices in this folder (hda-hdmi-sink), installed
# under /opt/icesuite-qemu so it sits beside the system QEMU and never replaces it.
#   out: ~/qemu-deb/icesuite-qemu_<QEMU_VER>+icesuite<REV>_amd64.deb
set -euo pipefail
QEMU_VER=10.0.6
QEMU_SHA256=c7c40c4b166871e775804e97fce4da65665d1cc93a5c6c9e2ede9d9ee992e7a0   # as IceFin Player's avsim pins it
REV=1
PREFIX=/opt/icesuite-qemu
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$HOME/qemu-build"; OUT="$HOME/qemu-deb"; SRC="$WORK/qemu-$QEMU_VER"; STAGE="$WORK/stage"
VERSION="$QEMU_VER+icesuite$REV"; DEB="icesuite-qemu_${VERSION}_amd64.deb"

echo "build-deb: build dependencies"
sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends build-essential ninja-build \
  pkg-config python3 python3-venv flex bison curl ca-certificates xz-utils dpkg-dev \
  libglib2.0-dev libpixman-1-dev libslirp-dev libspice-server-dev libcap-ng-dev libattr1-dev >/dev/null

mkdir -p "$WORK" "$OUT"
tarball="$WORK/qemu-$QEMU_VER.tar.xz"
[ -f "$tarball" ] || curl -fsSL "https://download.qemu.org/qemu-$QEMU_VER.tar.xz" -o "$tarball"
echo "$QEMU_SHA256  $tarball" | sha256sum -c --quiet - || { echo "build-deb: checksum mismatch for $tarball" >&2; exit 1; }
rm -rf "$SRC" "$STAGE"
tar -C "$WORK" -xf "$tarball"

cp "$HERE/hda-hdmi-sink.c" "$SRC/hw/audio/hda-hdmi-sink.c"
echo "system_ss.add(when: 'CONFIG_HDA', if_true: files('hda-hdmi-sink.c'))" >> "$SRC/hw/audio/meson.build"

echo "build-deb: configure and build QEMU $QEMU_VER (x86_64 system emulator and tools)"
# spice and vnc stay on so libvirt can run a lab guest on this binary; audio backends off: the sink captures
(cd "$SRC" && ./configure --prefix="$PREFIX" --target-list=x86_64-softmmu --enable-kvm --enable-slirp \
   --enable-spice --enable-tools --disable-docs --disable-werror --disable-gtk --disable-sdl --disable-opengl \
   --disable-xen --disable-capstone --disable-download --audio-drv-list= >/dev/null)
ninja -C "$SRC/build" >/dev/null
DESTDIR="$STAGE" ninja -C "$SRC/build" install >/dev/null
find "$STAGE$PREFIX/bin" "$STAGE$PREFIX/libexec" -type f -perm -u+x -exec strip --strip-unneeded {} +   # no debug symbols in the package
rm -f "$STAGE$PREFIX"/share/qemu/edk2-{arm,aarch64,riscv,loongarch64}-*   # firmware for targets not built (x86_64 only)

doc="$STAGE$PREFIX/share/doc/icesuite-qemu"
mkdir -p "$doc"
cp "$HERE/COPYING" "$HERE/hda-hdmi-sink.c" "$HERE/build-deb.sh" "$doc/"
cat > "$doc/SOURCE" <<EOF
icesuite-qemu $VERSION is QEMU $QEMU_VER, unchanged, from https://download.qemu.org/qemu-$QEMU_VER.tar.xz
(sha256 $QEMU_SHA256), with hda-hdmi-sink.c (in this folder) added to hw/audio/ and one line added to
hw/audio/meson.build. build-deb.sh (in this folder) is the complete build. Licence: GPL-2.0-or-later (COPYING).
Project: https://github.com/Stealthx3/icesuite-lab (qemu/)
EOF

echo "build-deb: package"
mkdir -p "$STAGE/DEBIAN" "$WORK/shlib/debian"
echo "Source: icesuite-qemu" > "$WORK/shlib/debian/control"
mapfile -t bins < <(find "$STAGE$PREFIX/bin" -type f -perm -u+x)
deps="$(cd "$WORK/shlib" && dpkg-shlibdeps -O --ignore-missing-info "${bins[@]}" 2>/dev/null | sed -n 's/^shlibs:Depends=//p')"
size="$(du -sk "$STAGE$PREFIX" | cut -f1)"
cat > "$STAGE/DEBIAN/control" <<EOF
Package: icesuite-qemu
Version: $VERSION
Architecture: amd64
Maintainer: Stealthx3 <6005279+Stealthx3@users.noreply.github.com>
Installed-Size: $size
Depends: $deps
Section: otherosfs
Priority: optional
Homepage: https://github.com/Stealthx3/icesuite-lab
Description: QEMU with the IceSuite lab devices, beside the system QEMU
 QEMU $QEMU_VER (x86_64 system emulator and tools) with IceSuite's virtual hardware kit devices
 (hda-hdmi-sink: a virtual HDMI TV or AV receiver), installed under $PREFIX. It never replaces the
 system QEMU; remove it with: apt-get remove icesuite-qemu
EOF
dpkg-deb --root-owner-group -Zxz --build "$STAGE" "$OUT/$DEB" >/dev/null
"$STAGE$PREFIX/bin/qemu-system-x86_64" -device help 2>&1 | grep -q '"hda-hdmi-sink"' \
  || { echo "build-deb: the built QEMU has no hda-hdmi-sink" >&2; exit 1; }
echo "build-deb: ok $OUT/$DEB ($(du -h "$OUT/$DEB" | cut -f1))"
