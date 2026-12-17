#!/usr/bin/env bash
# grimmory/up.sh — Grimmory with its MariaDB as a podman pod, seeded with generated books.
# Usage (inside the server guest, from server.sh): servers/grimmory/up.sh NAME IMAGE PORT ID
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; J="${ICESUITE_SERVERS_HOME:-$HOME/servers}"
# shellcheck disable=SC1091
. "$here/../pod.sh"
n="$1" img="$2" port="$3" id="$4"; d="$J/$n"
secrets "$n" DB_PASSWD DB_ROOT
python3 "$here/make-books.py" "$d/books"
mkdir -p "$d/data" "$d/bookdrop"
pod_fresh "$n" "$port" 6060 "$id"
db_up "$n" grimmory grimmory "$DB_PASSWD" "$DB_ROOT" "$d/db"
podman container exists "$n-app" || podman run -d --pod "$n" --name "$n-app" --restart=always \
  -e USER_ID="$(id -u)" -e GROUP_ID="$(id -g)" -e TZ=Etc/UTC \
  -e DATABASE_URL=jdbc:mariadb://127.0.0.1:3306/grimmory -e DATABASE_USERNAME=grimmory -e DATABASE_PASSWORD="$DB_PASSWD" \
  -e SWAGGER_ENABLED=false \
  -v "$d/data:/app/data:Z" -v "$d/books:/books:Z" -v "$d/bookdrop:/bookdrop:Z" "$img" >/dev/null
podman start "$n-app" >/dev/null
wait_http "http://127.0.0.1:$port/" 600
echo "server: $id ($img) on :$port"
python3 "$here/../setup_apps.py" grimmory "$n" "$port"
