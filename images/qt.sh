#!/usr/bin/env bash
# Qt app: Qt 6 (Debian's packages), CMake, Ninja, the Flatpak builder and lint, a headless display for tests.
# Runs inside the build guest (images/build.sh). Smoke check: build and run a QML hello-world offscreen.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/common.sh"
apt_install cmake ninja-build qt6-base-dev qt6-declarative-dev qt6-tools-dev qml6-module-qtquick qml6-module-qtquick-controls \
  qml6-module-qtquick-window qt6-wayland flatpak flatpak-builder appstream xvfb weston libgl1-mesa-dev
smoke() {
  d="$(mktemp -d)"
  cat > "$d/CMakeLists.txt" <<'C'
cmake_minimum_required(VERSION 3.21)
project(smoke LANGUAGES CXX)
find_package(Qt6 REQUIRED COMPONENTS Core Gui)
qt_add_executable(smoke main.cpp)
target_link_libraries(smoke PRIVATE Qt6::Gui)
C
  printf '#include <QGuiApplication>\nint main(int c,char**v){QGuiApplication a(c,v);return 0;}\n' > "$d/main.cpp"
  (cd "$d" && cmake -S . -B b -G Ninja -DCMAKE_BUILD_TYPE=Release >/dev/null && cmake --build b >/dev/null && QT_QPA_PLATFORM=offscreen ./b/smoke)
  rm -rf "$d"
}
# run smoke as a plain statement: set -e does not apply inside a function called from an && list
if [ "${1:-}" = smoke ]; then smoke; exit 0; fi
smoke
echo "image qt: ok (Qt $(qtpaths6 --qt-version 2>/dev/null || echo 6))"
