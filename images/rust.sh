#!/usr/bin/env bash
# Rust library: stable Rust with clippy and rustfmt, cargo-deny, cargo-fuzz (nightly), audio test tools.
# Runs inside the build guest (images/build.sh). Smoke check: cargo test on a sample crate.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/common.sh"
apt_install libasound2-dev libpipewire-0.3-dev libclang-dev clang pipewire pipewire-pulse wireplumber alsa-utils
if ! command -v rustup >/dev/null && [ ! -x "$HOME/.cargo/bin/rustup" ]; then
  curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --component clippy,rustfmt
fi
. "$HOME/.cargo/env"
rustup toolchain install nightly --profile minimal >/dev/null
cargo install --locked cargo-deny cargo-fuzz >/dev/null 2>&1
smoke() {
  d="$(mktemp -d)"; cargo new -q --lib "$d/smoke" && (cd "$d/smoke" && cargo test -q && cargo clippy -q -- -D warnings); rm -rf "$d"
}
# run smoke as a plain statement: set -e does not apply inside a function called from an && list
if [ "${1:-}" = smoke ]; then smoke; exit 0; fi
smoke
echo "image rust: ok ($(rustc --version))"
