#!/usr/bin/env bash
# .NET plug-in: the .NET 10 SDK (Jellyfin 12 plug-ins build on .NET 10) and the .NET 9 SDK (Jellyfin 10.11), via Microsoft's install script.
# Runs inside the build guest (images/build.sh). Smoke check: a class library built against both SDKs.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/common.sh"
apt_install libicu-dev
t="$(mktemp -d)"; curl -fsSLo "$t/dotnet-install.sh" https://dot.net/v1/dotnet-install.sh
for ch in 10.0 9.0; do sudo bash "$t/dotnet-install.sh" --channel "$ch" --install-dir /usr/local/dotnet >/dev/null; done
rm -rf "$t"; sudo ln -sf /usr/local/dotnet/dotnet /usr/local/bin/dotnet
export DOTNET_CLI_TELEMETRY_OPTOUT=1
echo 'export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_ROOT=/usr/local/dotnet' | sudo tee /etc/profile.d/dotnet.sh >/dev/null
smoke() {
  d="$(mktemp -d)"
  for tf in net10.0 net9.0; do (cd "$d" && dotnet new classlib -o "$tf" -f "$tf" --force >/dev/null && dotnet build -nologo -v q "$tf" >/dev/null); done
  rm -rf "$d"
}
# run smoke as a plain statement: set -e does not apply inside a function called from an && list
if [ "${1:-}" = smoke ]; then smoke; exit 0; fi
smoke
echo "image dotnet: ok ($(dotnet --list-sdks | awk '{print $1}' | paste -sd' '))"
