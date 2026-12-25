#!/usr/bin/env bash
# server.sh — run the shared test servers as rootless podman containers. Runs INSIDE the server guest;
# the host drives it through `icesuite labkit server …`, which resolves ports first.
# Usage: servers/server.sh provision        (Jellyfin in a container; RomM and Grimmory as pods, servers/<kind>/up.sh)
#        servers/server.sh up RESOLVED.json [id ...]   start servers (all, or the ids given) on their resolved ports
#        servers/server.sh down [id ...] | status | reset [id ...] | ports | kernel
# RESOLVED.json is servers.json with each server's "port" replaced by its resolved port.
# Generalized from IceFin Player's tests/icefin/servers/servers.sh (docs/ORIGINS.md).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; J="${ICESUITE_SERVERS_HOME:-$HOME/servers}"
rows() { python3 - "$1" "${@:2}" <<'PY'
import json, sys
cfg = json.load(open(sys.argv[1])); want = set(sys.argv[2:])
for s in cfg["servers"]:
    if not want or s["id"] in want or s["name"] in want:
        print(s["id"], s["name"], s["image"], s["port"], s["kind"])
PY
}
case "${1:-status}" in
  provision)
    sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq podman ffmpeg python3 iproute2 uidmap slirp4netns passt curl mkvtoolnix build-essential pkg-config libfontconfig-dev >/dev/null
    # IceFin Player's HDR10+ and Dolby Vision test clips (make-hdr-media.sh) need quietvoid's open-source tools
    if ! command -v hdr10plus_tool >/dev/null || ! command -v dovi_tool >/dev/null; then
      [ -x "$HOME/.cargo/bin/cargo" ] || curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal >/dev/null
      # not on crates.io: built from their tags, the versions IceFin Player's servers use (its docs/LAB.md)
      "$HOME/.cargo/bin/cargo" install --locked --quiet --git https://github.com/quietvoid/hdr10plus_tool --tag 1.7.2 hdr10plus_tool
      "$HOME/.cargo/bin/cargo" install --locked --quiet --git https://github.com/quietvoid/dovi_tool --tag 2.3.1 dovi_tool
      sudo ln -sf "$HOME/.cargo/bin/hdr10plus_tool" "$HOME/.cargo/bin/dovi_tool" /usr/local/bin/
    fi
    sudo loginctl enable-linger "$USER"
    # bring containers back after a reboot: podman-restart starts those with --restart=always (not unless-stopped)
    XDG_RUNTIME_DIR="/run/user/$(id -u)" systemctl --user enable podman-restart.service >/dev/null 2>&1 || true
    echo "server: provisioned (podman $(podman --version | awk '{print $3}'))" ;;
  up)
    cfg="${2:?resolved servers json}"; shift 2
    mkdir -p "$J"
    "$here/jellyfin/make-media.sh" "$J/media"
    if command -v hdr10plus_tool >/dev/null && command -v dovi_tool >/dev/null; then
      "$here/jellyfin/make-hdr-media.sh" "$J/media"   # HDR10+ and Dolby Vision clips, as IceFin Player's servers have
    else
      echo "server: no HDR10+ or Dolby Vision clips (run server provision for hdr10plus_tool and dovi_tool)" >&2
    fi
    jf=()
    while read -r id n img port kind; do
      if [ "$kind" != jellyfin ]; then "$here/$kind/up.sh" "$n" "$img" "$port" "$id"; continue; fi
      mkdir -p "$J/$n/config" "$J/$n/cache"
      if podman container exists "$n" && [ "$(podman inspect -f '{{(index (index .HostConfig.PortBindings "8096/tcp") 0).HostPort}}' "$n" 2>/dev/null)" != "$port" ]; then
        podman rm -f "$n" >/dev/null   # its port was remapped: recreate (config and media are kept)
      fi
      if ! podman container exists "$n"; then
        podman run -d --name "$n" -p "$port:8096" -v "$J/$n/config:/config:Z" -v "$J/$n/cache:/cache:Z" \
          -v "$J/media:/media:ro,Z" --label icesuite-lab.server="$id" --restart=always "$img" >/dev/null
      fi
      podman update --restart=always "$n" >/dev/null 2>&1 || true   # older containers: podman-restart only brings back "always"
      podman start "$n" >/dev/null; echo "server: $id ($img) on :$port"
      [ "$kind" = jellyfin ] && jf+=("$id")
    done < <(rows "$cfg" "$@")
    if [ "${#jf[@]}" -gt 0 ]; then
      # setup.py reads the servers it is given; $J/creds.json holds its throwaway admin credentials (never printed)
      python3 - "$cfg" "${jf[@]}" > "$J/jellyfin.json" <<'PY'
import json, sys
cfg = json.load(open(sys.argv[1])); ids = set(sys.argv[2:])
cfg["servers"] = [s for s in cfg["servers"] if s["id"] in ids]
print(json.dumps(cfg))
PY
      JF_HOME="$J" python3 "$here/jellyfin/setup.py" "$J/jellyfin.json"
    fi ;;
  # podman's -f ignores a missing pod, so test which one exists instead of chaining with ||
  down) shift; while read -r id n _; do if podman pod exists "$n"; then podman pod stop -t 10 "$n" >/dev/null; elif podman container exists "$n"; then podman stop -t 10 "$n" >/dev/null; fi; echo "server: $id stopped"; done < <(rows "$here/servers.json" "$@") ;;
  reset) shift; while read -r id n _; do if podman pod exists "$n"; then podman pod rm -f "$n" >/dev/null; elif podman container exists "$n"; then podman rm -f "$n" >/dev/null; fi; podman unshare rm -rf "$J/$n"; echo "server: $id reset"; done < <(rows "$here/servers.json" "$@") ;;
  kernel)   # Debian's generic kernel as the only one (uinput, joydev for the pad walk), as images/hw.sh does
    sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq linux-image-amd64 >/dev/null
    mapfile -t cloud < <(dpkg-query -W -f '${Package}\n' 'linux-image-*cloud*' 2>/dev/null || true)
    if [ "${#cloud[@]}" -gt 0 ]; then sudo DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq "${cloud[@]}" >/dev/null; fi
    sudo update-grub >/dev/null 2>&1
    echo "server: the generic kernel runs from the next boot" ;;
  status) podman ps -a --format '{{.Names}} {{.Image}} {{.Status}} {{.Ports}}' ;;
  ports) ss -Hltn ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
