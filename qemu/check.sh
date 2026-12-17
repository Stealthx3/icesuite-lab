#!/usr/bin/env bash
# check.sh — is the IceSuite QEMU installed and working? (`icesuite lab qemu check`). GPL-2.0-or-later.
# Runs on a host or in a guest; needs only the package and this checkout (for an ELD from kit/eld.py).
# One line per fact, `ok ...` or `FAIL ...`; exit 1 on any FAIL. Starts QEMU paused (TCG, no disk, no
# network), so it never needs KVM and never counts as a guest.
set -uo pipefail
PREFIX=/opt/icesuite-qemu; Q="$PREFIX/bin/qemu-system-x86_64"; WANT_VER="${ICESUITE_QEMU_VER:-10.0.6}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fails=0
ok() { echo "ok   $*"; }
no() { echo "FAIL $*"; fails=$((fails + 1)); }

ver="$(dpkg-query -W -f '${Version} ${db:Status-Abbrev}' icesuite-qemu 2>/dev/null)"
[[ "$ver" == *" ii "* ]] && ok "package icesuite-qemu ${ver%% *} installed" || no "package icesuite-qemu not installed (icesuite lab qemu install)"
if [ ! -x "$Q" ]; then no "no $Q"; echo "check: $fails failing"; exit 1; fi
v="$("$Q" --version | head -n1)"
[[ "$v" == *"version $WANT_VER"* ]] && ok "$v" || no "$v (want $WANT_VER)"
"$Q" -device help 2>&1 | grep -q '"hda-hdmi-sink"' && ok "device hda-hdmi-sink present" || no "no hda-hdmi-sink device"
[ -x "$PREFIX/bin/qemu-img" ] && ok "qemu-img present" || no "no $PREFIX/bin/qemu-img"

sys="$(command -v qemu-system-x86_64 || true)"
if [ -n "$sys" ]; then
  owner="$(dpkg -S "$(readlink -f "$sys")" 2>/dev/null | cut -d: -f1)"
  [ "$owner" != icesuite-qemu ] && ok "system QEMU untouched ($sys from ${owner:-no package})" || no "the system QEMU path belongs to icesuite-qemu"
else
  ok "no system QEMU on PATH (nothing to keep apart)"
fi

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
python3 "$HERE/../kit/eld.py" build tv-basic "$tmp/sink.eld" >/dev/null 2>&1 || no "kit/eld.py could not build the tv-basic ELD"
out="$(printf '%s\n' '{"execute":"qmp_capabilities"}' \
  '{"execute":"qom-get","arguments":{"path":"/machine/peripheral/sink","property":"connected"}}' \
  '{"execute":"quit"}' | timeout 60 "$Q" -nodefaults -display none -machine q35 -accel tcg -S \
  -device ich9-intel-hda,id=hda -device "hda-hdmi-sink,id=sink,bus=hda.0,connected=on,eld=$tmp/sink.eld,capture=$tmp" \
  -qmp stdio 2>&1)"
grep -q '"return": true' <<<"$out" && ok "a paused machine starts with the sink (tv-basic ELD), connected=on over QMP" \
  || no "the sink did not start: $(grep -m1 -iE 'error|qemu-system' <<<"$out")"

echo "check: $fails failing"
[ "$fails" -eq 0 ]
