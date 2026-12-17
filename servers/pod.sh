#!/usr/bin/env bash
# pod.sh — helpers for servers that run as a podman pod: the app plus its own MariaDB (sourced by
# servers/<kind>/up.sh inside the server guest). Database passwords are generated in the guest, kept in
# $J/<name>/secrets.env (mode 600), never printed and never in the repository.
set -euo pipefail
: "${J:?}"
MARIADB_IMAGE="${MARIADB_IMAGE:-docker.io/library/mariadb:11.8.9}"
secrets() { # secrets NAME VAR... : make or load NAME's generated secrets
  local f="$J/$1/secrets.env"; shift; mkdir -p "$(dirname "$f")"
  if [ ! -s "$f" ]; then
    (umask 077; for v in "$@"; do
      # 256 random bytes keep about 62 alphanumerics after tr: cut to 32 and insist on the full length
      local p; p="$(head -c 256 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-32)"
      [ "${#p}" -eq 32 ] || { echo "server: could not generate a 32-character secret" >&2; exit 1; }
      printf '%s=%s\n' "$v" "$p"
    done > "$f") || return 1
  fi
  # shellcheck disable=SC1090
  . "$f"
}
pod_port() { podman pod inspect -f '{{range .InfraConfig.PortBindings}}{{(index . 0).HostPort}}{{end}}' "$1" 2>/dev/null || true; }
pod_fresh() { # pod_fresh NAME HOSTPORT INTERNALPORT ID : (re)create the pod when missing or its port moved
  local n="$1" port="$2" inner="$3" id="$4"
  if podman pod exists "$n" && [ "$(pod_port "$n")" != "$port" ]; then podman pod rm -f "$n" >/dev/null; fi
  podman pod exists "$n" || podman pod create --name "$n" -p "$port:$inner" --label icesuite-lab.server="$id" >/dev/null
}
db_up() { # db_up POD DB USER PASS ROOTPASS DATADIR
  local pod="$1" db="$2" user="$3" pass="$4" root="$5" data="$6"; mkdir -p "$data"
  podman container exists "$pod-db" || podman run -d --pod "$pod" --name "$pod-db" --restart=always \
    -e MARIADB_DATABASE="$db" -e MARIADB_USER="$user" -e MARIADB_PASSWORD="$pass" -e MARIADB_ROOT_PASSWORD="$root" \
    -v "$data:/var/lib/mysql:Z" "$MARIADB_IMAGE" >/dev/null
  podman start "$pod-db" >/dev/null
  for _ in $(seq 60); do podman exec "$pod-db" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && return 0; sleep 2; done
  echo "server: $pod-db did not become healthy" >&2; return 1
}
wait_http() { # wait_http URL SECONDS
  local end=$((SECONDS + ${2:-300}))
  until curl -fsS -o /dev/null "$1"; do (( SECONDS < end )) || { echo "server: $1 did not answer" >&2; return 1; }; sleep 3; done
}
