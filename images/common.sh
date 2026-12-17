#!/usr/bin/env bash
# common.sh — shared provisioning for every base image (sourced by images/<kind>.sh, inside the build guest).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt_install() { sudo -E apt-get install -y -qq --no-install-recommends "$@" >/dev/null; }
sudo -E apt-get update -qq
apt_install ca-certificates curl git rsync build-essential pkg-config unzip xz-utils jq shellcheck python3
# Node 24 for icesuite (devkit and its plug-ins), from the official tarball with its checksum checked
NODE_VER="${NODE_VER:-v24.12.0}"
if ! command -v node >/dev/null || [ "$(node -v)" != "$NODE_VER" ]; then
  t="$(mktemp -d)"; f="node-$NODE_VER-linux-x64.tar.xz"
  curl -fsSLo "$t/$f" "https://nodejs.org/dist/$NODE_VER/$f"
  curl -fsSLo "$t/SHASUMS256.txt" "https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt"
  (cd "$t" && grep " $f\$" SHASUMS256.txt | sha256sum -c --quiet)
  sudo tar -xJf "$t/$f" -C /usr/local --strip-components=1; rm -rf "$t"
fi
