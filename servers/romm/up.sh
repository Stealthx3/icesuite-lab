#!/usr/bin/env bash
# romm/up.sh — RomM with its MariaDB as a podman pod, seeded with generated test cartridges.
# Usage (inside the server guest, from server.sh): servers/romm/up.sh NAME IMAGE PORT ID
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; J="${ICESUITE_SERVERS_HOME:-$HOME/servers}"
# shellcheck disable=SC1091
. "$here/../pod.sh"
n="$1" img="$2" port="$3" id="$4"; d="$J/$n"
secrets "$n" DB_PASSWD DB_ROOT ROMM_AUTH_SECRET_KEY
"$here/make-roms.sh" "$d/library"
mkdir -p "$d/resources" "$d/redis" "$d/assets" "$d/config"
[ -f "$d/config/config.yml" ] || printf 'exclude:\n  platforms: []\n' > "$d/config/config.yml"
pod_fresh "$n" "$port" 8080 "$id"
db_up "$n" romm romm-user "$DB_PASSWD" "$DB_ROOT" "$d/db"
podman container exists "$n-app" || podman run -d --pod "$n" --name "$n-app" --restart=always \
  -e DB_HOST=127.0.0.1 -e DB_NAME=romm -e DB_USER=romm-user -e DB_PASSWD="$DB_PASSWD" \
  -e ROMM_AUTH_SECRET_KEY="$ROMM_AUTH_SECRET_KEY" -e HASHEOUS_API_ENABLED=false -e SCAN_WORKERS=2 -e WEB_SERVER_CONCURRENCY=2 \
  -v "$d/resources:/romm/resources:Z" -v "$d/redis:/redis-data:Z" -v "$d/library:/romm/library:ro,Z" \
  -v "$d/assets:/romm/assets:Z" -v "$d/config:/romm/config:Z" "$img" >/dev/null
podman start "$n-app" >/dev/null
wait_http "http://127.0.0.1:$port/api/heartbeat" 300
echo "server: $id ($img) on :$port"
python3 "$here/../setup_apps.py" romm "$n" "$port"
