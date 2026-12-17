#!/usr/bin/env bash
# Hardware tests: Debian's generic kernel as the boot default (DRM, uinput, vivid, rc-loopback), input and video tools.
# Runs inside the build guest (images/build.sh). Smoke check after a fresh boot: the generic kernel runs and
# the kit's layer 2 can use it (kit/hw_guest.py need drm|uhid|uinput); during the build, what is installed.
# For the virtual hardware kit (docs/LAB.md, "Which kit features need the generic kernel") and InputCaps.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/common.sh"
TOOLS=(evtest libinput-tools v4l-utils ir-keytable lirc strace edid-decode alsa-utils usbutils pciutils kmod)
apt_install linux-image-amd64 "${TOOLS[@]}"
# the generic kernel only: with the cloud one gone, it is GRUB's default
mapfile -t cloud < <(dpkg-query -W -f '${Package}\n' 'linux-image-*cloud*' 2>/dev/null || true)
[ "${#cloud[@]}" -eq 0 ] || sudo -E apt-get purge -y -qq "${cloud[@]}" >/dev/null
printf '%s\n' uinput uhid > /tmp/icesuite-hw.conf && sudo install -m 644 /tmp/icesuite-hw.conf /etc/modules-load.d/icesuite-hw.conf
sudo update-grub >/dev/null 2>&1 || true

installed() {
  ls /boot/vmlinuz-*-amd64 >/dev/null 2>&1 || { echo "image hw: no generic kernel in /boot" >&2; return 1; }
  ! ls /boot/vmlinuz-*cloud* >/dev/null 2>&1 || { echo "image hw: a cloud kernel is still installed" >&2; return 1; }
  for b in evtest libinput v4l2-ctl ir-keytable irw strace edid-decode; do
    command -v "$b" >/dev/null || { echo "image hw: $b missing" >&2; return 1; }
  done
  k="$(basename "$(ls /boot/vmlinuz-*-amd64 | sort -V | tail -n1)")"; k="${k#vmlinuz-}"
  for m in vivid rc-loopback uinput uhid virtio-gpu hid-playstation hid-nintendo snd-hda-intel snd-hda-codec-hdmi; do
    /usr/sbin/modinfo -k "$k" "$m" >/dev/null 2>&1 || { echo "image hw: module $m missing from $k" >&2; return 1; }
  done
}
smoke() {   # after a fresh boot from the image (images/verify.sh), from the pushed checkout
  installed
  case "$(uname -r)" in *cloud*) echo "image hw: booted the cloud kernel $(uname -r)" >&2; return 1 ;; esac
  for n in drm uhid uinput; do sudo python3 "$here/../kit/hw_guest.py" need "$n" || return 1; done
  sudo modprobe vivid && sudo modprobe rc-loopback || { echo "image hw: modprobe vivid or rc-loopback failed" >&2; return 1; }
  # whole outputs, then grep: with pipefail, grep -q closing a pipe early would fail the lister
  v4l="$(v4l2-ctl --list-devices 2>&1)"; rc="$(ir-keytable 2>&1)"
  grep -q 'vivid' <<<"$v4l" || { echo "image hw: no vivid video device" >&2; return 1; }
  grep -q 'Driver: rc-loopback' <<<"$rc" || { echo "image hw: no rc-loopback remote" >&2; return 1; }
}
# run as plain statements: set -e does not apply inside a function called from an && list
if [ "${1:-}" = smoke ]; then smoke; echo "image hw: ok ($(uname -r))"; exit 0; fi
installed
echo "image hw: ok (installed; the generic kernel runs from the next boot)"
