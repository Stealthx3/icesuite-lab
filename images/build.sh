#!/usr/bin/env bash
# build.sh — build one IceSuite base image: a build guest from the Debian 13 base, provisioned by
# images/<kind>.sh, cleaned, then flattened into a new versioned volume icesuite-img-<kind>-<date>.qcow2 in
# the lab pool. The build guest is destroyed afterwards. Base volumes (lab-base-*) are only ever read.
# Usage: images/build.sh KIND        (run from the repository root; icesuite labkit image build KIND)
set -euo pipefail
kind="${1:?usage: images/build.sh KIND}"
case "$kind" in rust|qt|kotlin|dotnet|web|hw) ;; *) echo "usage: images/build.sh KIND (KIND: rust, qt, kotlin, dotnet, web, hw)" >&2; exit 2 ;; esac
here="$(cd "$(dirname "$0")" && pwd)"
[ -f "$here/$kind.sh" ] || { echo "build: no images/$kind.sh" >&2; exit 2; }
export LAB_ENV=lab.image.env   # machine.json lab.maxGuestsIgnore leaves lab-ti-* out of the cap
if [ -n "${ICESUITE_DEVKIT:-}" ]; then lab() { node "$ICESUITE_DEVKIT/bin/icesuite.mjs" lab "$@"; }; else lab() { icesuite lab "$@"; }; fi
set -a; . ./lab.image.env; set +a
uri="${LAB_URI:-qemu:///system}"; pool="${LAB_POOL:-VMDisks}"
role="img-$kind"; guest="lab-icesuite-lab-$role"; out="icesuite-img-$kind-$(date +%Y%m%d).qcow2"
virsh -q -c "$uri" vol-info --pool "$pool" "$out" >/dev/null 2>&1 && { echo "build: $out already exists; delete it or wait a day" >&2; exit 1; }
# shellcheck disable=SC1091
. "$here/../lib/space.sh"
# the build guest's overlay, then the flattened copy: about twice the image (rust ~8 GB, the others up to ~10)
space_check "$pool" "$uri" "${IMAGE_EXPECT_GB:-20}" "building the $kind image"
lab up "$role"
lab push "$role"
lab exec -r "$role" "bash images/$kind.sh"
# clean so every guest made from the image gets its own identity: cloud-init state, machine id, SSH host keys, the pushed tree
lab exec -r "$role" "sudo cloud-init clean --logs --machine-id --seed; sudo rm -f /etc/ssh/ssh_host_*; rm -rf ~/src; sudo fstrim -av >/dev/null || true; sync"
lab down "$role"
for _ in $(seq 60); do [ "$(virsh -c "$uri" domstate "$guest")" = "shut off" ] && break; sleep 2; done
vol="$guest.qcow2"
virsh -c "$uri" vol-dumpxml --pool "$pool" "$vol" >/dev/null
# vol-create-from copies with qemu-img convert, which flattens the backing chain into one stand-alone volume
virsh -c "$uri" vol-create-from "$pool" <(printf '<volume><name>%s</name><target><format type="qcow2"/></target></volume>' "$out") "$vol" --inputpool "$pool"
lab destroy "$role"
echo "build: $out in pool $pool. Add it to this machine's bases: machine.json lab.bases.$kind = { vol: \"$out\", osVariant: \"debian13\" }"
