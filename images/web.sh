#!/usr/bin/env bash
# Web service stack: Node 24 with pnpm, Python 3 with venv, podman and compose, Playwright's Chromium for UI tests.
# Runs inside the build guest (images/build.sh). Smoke check: a node HTTP server answered over curl, a podman container run.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/common.sh"
apt_install python3-venv python3-pip podman podman-compose uidmap slirp4netns passt dbus-user-session
sudo corepack enable
d="$HOME/.cache/icesuite-playwright"; mkdir -p "$d"
(cd "$d" && [ -f package.json ] || npm init -y >/dev/null) && (cd "$d" && npm i -s playwright@1 >/dev/null && sudo npx playwright install-deps chromium >/dev/null && npx playwright install chromium >/dev/null)
smoke() {
  node -e 'require("http").createServer((q,s)=>s.end("ok")).listen(18080)' & p=$!; sleep 1
  curl -fsS http://127.0.0.1:18080 | grep -qx ok; kill $p
  podman run --rm docker.io/library/alpine:3 true
}
# run smoke as a plain statement: set -e does not apply inside a function called from an && list
if [ "${1:-}" = smoke ]; then smoke; exit 0; fi
smoke
echo "image web: ok (node $(node -v), $(podman --version))"
