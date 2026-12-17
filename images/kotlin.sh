#!/usr/bin/env bash
# Kotlin app: Temurin-compatible JDK 21 (Debian's OpenJDK), Gradle 8, Android command-line tools (SDK licences left to the project).
# Runs inside the build guest (images/build.sh). Smoke check: a Kotlin/JVM hello-world built with Gradle.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; . "$here/common.sh"
apt_install openjdk-21-jdk-headless
GRADLE_VER="${GRADLE_VER:-8.14.3}"
if [ ! -x "/opt/gradle-$GRADLE_VER/bin/gradle" ]; then
  t="$(mktemp -d)"; curl -fsSLo "$t/g.zip" "https://services.gradle.org/distributions/gradle-$GRADLE_VER-bin.zip"
  curl -fsSLo "$t/g.sha256" "https://services.gradle.org/distributions/gradle-$GRADLE_VER-bin.zip.sha256"
  echo "$(cat "$t/g.sha256")  $t/g.zip" | sha256sum -c --quiet
  sudo unzip -q "$t/g.zip" -d /opt; sudo ln -sf "/opt/gradle-$GRADLE_VER/bin/gradle" /usr/local/bin/gradle; rm -rf "$t"
fi
smoke() {
  d="$(mktemp -d)"; mkdir -p "$d/src/main/kotlin"
  printf 'plugins { kotlin("jvm") version "2.2.21"; application }\nrepositories { mavenCentral() }\napplication { mainClass.set("MainKt") }\n' > "$d/build.gradle.kts"
  printf 'rootProject.name = "smoke"\n' > "$d/settings.gradle.kts"
  printf 'fun main() = println("hello")\n' > "$d/src/main/kotlin/Main.kt"
  (cd "$d" && gradle -q --no-daemon run | grep -qx hello); rm -rf "$d"
}
# run smoke as a plain statement: set -e does not apply inside a function called from an && list
if [ "${1:-}" = smoke ]; then smoke; exit 0; fi
smoke
echo "image kotlin: ok ($(java -version 2>&1 | head -1))"
