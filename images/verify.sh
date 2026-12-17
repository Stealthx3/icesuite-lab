#!/usr/bin/env bash
# verify.sh — boot a fresh guest from a built image and run that image's smoke check, then destroy the guest.
# Usage: images/verify.sh KIND VOLUME     (e.g. images/verify.sh rust icesuite-img-rust-20261217.qcow2)
set -euo pipefail
kind="${1:?usage: images/verify.sh KIND VOLUME}" vol="${2:?usage: images/verify.sh KIND VOLUME}"
case "$kind" in rust|qt|kotlin|dotnet|web|hw) ;; *) echo "usage: images/verify.sh KIND VOLUME (KIND: rust, qt, kotlin, dotnet, web, hw)" >&2; exit 2 ;; esac
[[ "$vol" =~ ^[A-Za-z0-9._-]+\.qcow2$ ]] || { echo "verify: VOLUME must be a volume name ending in .qcow2" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"; root="$(cd "$here/.." && pwd)"
if [ -n "${ICESUITE_DEVKIT:-}" ]; then lab() { node "$ICESUITE_DEVKIT/bin/icesuite.mjs" lab "$@"; }; else lab() { icesuite lab "$@"; }; fi
mkdir -p "$root/.lab"; env="$root/.lab/verify-$kind.env"
sed -e "s/^LAB_BASE=.*/LAB_BASE_VOL=$vol\nLAB_OS_VARIANT=debian13/" "$root/lab.image.env" > "$env"
export LAB_ENV="$env"; role="verify-$kind"
trap 'lab destroy "$role" >/dev/null 2>&1 || true' EXIT
lab up "$role"; lab push "$role"
lab exec -r "$role" "[ -f ~/.cargo/env ] && . ~/.cargo/env; [ -f /etc/profile.d/dotnet.sh ] && . /etc/profile.d/dotnet.sh; bash images/$kind.sh smoke && echo \"verify: $vol boots and passes the $kind smoke check\""
