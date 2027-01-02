#!/usr/bin/env bash
# fresh-guest.sh — the P4 gate, option (c) (owner, 24 Dec): the IceSuite QEMU package on a fresh lab guest.
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Usage: qemu/fresh-guest.sh [--keep]
#
# 1. A fresh guest (lab-icesuite-lab-p4-fresh) from the newest hw base image, as a new host would start out.
# 2. The built package installed there (`apt-get install ./icesuite-qemu_*.deb`, what `qemu install` runs) and
#    `qemu/check.sh` (`qemu check`).
# 3. A guest with the HDMI sink on that QEMU (`hw av up` inside it, nested KVM, booting the same hw image) and
#    `hw sinks`: every sink profile's ELD read back by that guest's kernel.
# The rows land in ~/.local/state/icesuite-lab/gate/p4-fresh-<time>/; compare them with the workstation's
# `hw sinks` rows (qemu/compare-sinks.mjs). The guest is destroyed after, unless --keep.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$(cd "$here/.." && pwd)"
case "$#:${1:-}" in 0:) keep=0 ;; 1:--keep) keep=1 ;; *) echo "usage: qemu/fresh-guest.sh [--keep]" >&2; exit 2 ;; esac
if [ -n "${ICESUITE_DEVKIT:-}" ]; then lab() { node "$ICESUITE_DEVKIT/bin/icesuite.mjs" lab "$@"; }; else lab() { icesuite lab "$@"; }; fi
state="${XDG_STATE_HOME:-$HOME/.local/state}/icesuite-lab"
deb="$(find "$state/qemu" -maxdepth 1 -name 'icesuite-qemu_*_amd64.deb' 2>/dev/null | sort | tail -n 1)"
[ -n "$deb" ] || { echo "fresh-guest: no package built (icesuite lab qemu build)" >&2; exit 1; }
pool="${LAB_POOL:-VMDisks}"
vol="$(virsh -q -c qemu:///system vol-list "$pool" | awk '{print $1}' | grep -E '^icesuite-img-hw-[0-9]{8}\.qcow2$' | sort | tail -n 1)"
[ -n "$vol" ] || { echo "fresh-guest: no icesuite-img-hw-<date>.qcow2 in $pool (image build hw)" >&2; exit 1; }
pp="$(virsh -q -c qemu:///system pool-dumpxml "$pool" | sed -n 's:.*<path>\(.*\)</path>.*:\1:p' | head -1)"
img="$pp/${vol/icesuite-img-/icesuite-session-}"   # the user-readable copy `hw av up` makes
[ -r "$img" ] || { echo "fresh-guest: no readable $img (run icesuite lab hw av up once on this host)" >&2; exit 1; }

mkdir -p "$root/.lab"; env="$root/.lab/p4-fresh.env"
sed -e "s/^LAB_BASE=.*/LAB_BASE_VOL=$vol\nLAB_OS_VARIANT=debian13/" -e 's/^LAB_DISK_GB=.*/LAB_DISK_GB=30/' "$root/lab.image.env" > "$env"
export LAB_ENV="$env"; role=p4-fresh
out="$state/gate/p4-fresh-$(date -u +%Y%m%dT%H%M%S)"; mkdir -p "$out"
[ "$keep" -eq 1 ] || trap 'lab destroy "$role" >/dev/null 2>&1 || true' EXIT
lab up "$role"
lab push "$role"
lab put "$deb" /home/lab/pkg "$role"
lab put "$img" /home/lab/img "$role"
# shellcheck disable=SC2016 # expanded in the guest
lab exec -r "$role" 'set -e
  echo "== a fresh guest: $(. /etc/os-release; echo "$PRETTY_NAME"), kernel $(uname -r), /dev/kvm $([ -e /dev/kvm ] && echo present || echo MISSING)"
  dpkg-query -W icesuite-qemu >/dev/null 2>&1 && { echo "FAIL the package was there before the install"; exit 1; } || echo "ok   no icesuite-qemu before the install"
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ~/pkg/icesuite-qemu_*_amd64.deb genisoimage >/dev/null
  echo "== qemu check"; bash qemu/check.sh
  sudo usermod -aG kvm lab
  [ -f ~/.ssh/id_ed25519 ] || ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/id_ed25519'
# a new login for the kvm group; the av guest boots the same hw image, nested
lab exec -r "$role" 'set -e
  export PATH=/opt/icesuite-qemu/bin:$PATH ICESUITE_AV_IMAGE=$(ls ~/img/*.qcow2) ICESUITE_AV_DIR=$HOME/av LAB_SSH_KEY=$HOME/.ssh/id_ed25519.pub
  echo "== hw av up (the HDMI sink on the package QEMU, inside this guest)"; LAB_HOST_RESERVE_MB=0 node bin/labkit.mjs hw av up   # this guest serves nothing else
  echo "== hw sinks"; node bin/labkit.mjs hw sinks || true
  node bin/labkit.mjs hw av down
  mkdir -p ~/p4-out; cp ~/.local/state/icesuite-lab/gate/sinks-*.json ~/p4-out/'
lab pull /home/lab/p4-out/ "$out" "$role"
echo "fresh-guest: rows in ${out/#$HOME/\~}"
