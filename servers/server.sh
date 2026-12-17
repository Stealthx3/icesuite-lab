#!/usr/bin/env bash
# server.sh — run the shared test servers as rootless podman containers. Runs INSIDE the server guest;
# the host drives it through `icesuite labkit server …`, which resolves ports first.
# Usage: servers/server.sh provision
#        servers/server.sh up RESOLVED.json [id ...]   start servers (all, or the ids given) on their resolved ports
#        servers/server.sh down [id ...] | status | reset [id ...] | ports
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
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq podman ffmpeg python3 iproute2 uidmap slirp4netns >/dev/null
    sudo loginctl enable-linger "$USER"
    echo "server: provisioned (podman $(podman --version | awk '{print $3}'))" ;;
  up)
    cfg="${2:?resolved servers json}"; shift 2
    mkdir -p "$J"
    "$here/jellyfin/make-media.sh" "$J/media"
    jf=()
    while read -r id n img port kind; do
      mkdir -p "$J/$n/config" "$J/$n/cache"
      if podman container exists "$n" && [ "$(podman inspect -f '{{(index (index .HostConfig.PortBindings "8096/tcp") 0).HostPort}}' "$n" 2>/dev/null)" != "$port" ]; then
        podman rm -f "$n" >/dev/null   # its port was remapped: recreate (config and media are kept)
      fi
      if ! podman container exists "$n"; then
        podman run -d --name "$n" -p "$port:8096" -v "$J/$n/config:/config:Z" -v "$J/$n/cache:/cache:Z" \
          -v "$J/media:/media:ro,Z" --label icesuite-lab.server="$id" --restart=unless-stopped "$img" >/dev/null
      fi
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
  down) shift; while read -r id n _; do podman stop -t 10 "$n" >/dev/null 2>&1 || true; echo "server: $id stopped"; done < <(rows "$here/servers.json" "$@") ;;
  reset) shift; while read -r id n _; do podman rm -f "$n" >/dev/null 2>&1 || true; podman unshare rm -rf "$J/$n"; echo "server: $id reset"; done < <(rows "$here/servers.json" "$@") ;;
  status) podman ps -a --filter label=icesuite-lab.server --format '{{.Labels}} {{.Image}} {{.Status}} {{.Ports}}' ;;
  ports) ss -Hltn ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
