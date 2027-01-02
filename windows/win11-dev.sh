#!/usr/bin/env bash
# win11-dev.sh — the IceSuite Windows 11 development guest (WS1), driven from the Linux host.
# Usage: windows/win11-dev.sh build [--iso FILE]   create the guest and install Windows unattended (30-60 min);
#                                       FILE: the install ISO, in the install-media pool's folder (default: the
#                                       newest evaluation ISO there; WIN_MEDIA in win11-dev.env)
#        windows/win11-dev.sh finish     resume a build's wait: first logon done, answer-file disc removed
#        windows/win11-dev.sh provision  install the toolchains over SSH (windows/provision.ps1)
#        windows/win11-dev.sh check      WS1 gate: each toolchain builds a hello-world (windows/check.ps1)
#        windows/win11-dev.sh up|down|status|ip|ssh [CMD]|view
#        windows/win11-dev.sh put LOCAL... GUEST_DIR | get GUEST_PATH... LOCAL_DIR   scp, recursive (C:/x/y paths)
#        windows/win11-dev.sh autologon on|off|status   Windows signs the lab account in at every start (docs/LAB.md)
#        windows/win11-dev.sh desktop [--timeout SECONDS] CMD   run CMD in the signed-in desktop session
#        windows/win11-dev.sh updates    is Windows installing updates? exit 0 no, 10 yes, 11 it waits for a restart, 12 don't know
#        windows/win11-dev.sh visit --as NAME --results DIR [--setup F.ps1] [--test F.ps1] ...   one unattended visit (docs/LAB.md)
#        windows/win11-dev.sh copy make | list | restore NAME | delete NAME   a cold copy of the disk (docs/LAB.md)
#        windows/win11-dev.sh usb attach HOST:PORT | usb detach   a USB device another lab guest offers with usbredirect
#        windows/win11-dev.sh destroy    remove the guest, its disk, NVRAM and TPM state (revert by rebuild)
# Host exception to VM Lab Standard v1.4 (docs/LAB.md): UEFI + Secure Boot + TPM 2.0, no cloud-init, no
# internal snapshots. It counts as one of the IceSuite guests; shut it down after each work unit.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck disable=SC1091
. "$ROOT/windows/win11-dev.env"
# shellcheck disable=SC2034 # read by cap.sh
CAP_GUEST="$WIN_GUEST"
# shellcheck source=lib/cap.sh
. "$ROOT/lib/cap.sh"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/icesuite-lab/win11-dev"
KEY="${LAB_SSH_KEY:-$HOME/.ssh/id_ed25519.pub}"
V() { virsh -q -c "$WIN_URI" "$@"; }
die() { echo "win11-dev: $*" >&2; exit 1; }
say() { echo "win11-dev: $*"; }
exists() { V dominfo "$WIN_GUEST" >/dev/null 2>&1; }
missing() { # true only if virsh answers and lists no such guest; no answer ends the command, so nobody takes it for "off"
  local names
  ! exists || return 1
  names="$(V list --all --name 2>/dev/null)" || die "virsh gives no answer, so $WIN_GUEST may still be running"
  ! grep -qxF "$WIN_GUEST" <<< "$names" || die "virsh lists $WIN_GUEST but can't describe it, so it may still be running"
}
state() { V domstate "$WIN_GUEST" 2>/dev/null | head -1; }
ip_of() { V domifaddr "$WIN_GUEST" --source lease 2>/dev/null | awk '/ipv4/ {sub(/\/.*/, "", $4); print $4; exit}'; }
SSH_OPTS=(-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$STATE/known_hosts" -o ConnectTimeout=5 -o BatchMode=yes -o LogLevel=ERROR)
gssh() { local ip; ip="$(ip_of)"; [ -n "$ip" ] || die "no address yet (is it running? $(state))"; ssh "${SSH_OPTS[@]}" "$WIN_USER@$ip" "$@"; }
probe() { local ip; ip="$(ip_of)"; [ -n "$ip" ] && ssh "${SSH_OPTS[@]}" "$WIN_USER@$ip" "$@"; }   # like gssh, never exits
gscp() { local ip; ip="$(ip_of)"; scp -q "${SSH_OPTS[@]}" "$1" "$WIN_USER@$ip:$2"; }
# put LOCAL... GUEST_DIR and get GUEST_PATH... LOCAL_DIR: so sessions needn't write scp lines by hand. Guest paths
# take forward slashes (C:/Users/lab/src); the guest folder of a put is made first.
cmd_put() {
  [ $# -ge 2 ] || { echo "usage: put LOCAL... GUEST_DIR" >&2; exit 2; }
  local dest="${*: -1}" ip; set -- "${@:1:$#-1}"
  ip="$(ip_of)"; [ -n "$ip" ] || die "no address yet (is it running? $(state))"
  gssh "New-Item -ItemType Directory -Force '${dest//\'/}' | Out-Null"
  scp -q -r "${SSH_OPTS[@]}" "$@" "$WIN_USER@$ip:$dest"
}
cmd_get() {
  [ $# -ge 2 ] || { echo "usage: get GUEST_PATH... LOCAL_DIR" >&2; exit 2; }
  local dest="${*: -1}" ip src=(); set -- "${@:1:$#-1}"
  ip="$(ip_of)"; [ -n "$ip" ] || die "no address yet (is it running? $(state))"
  for p in "$@"; do src+=("$WIN_USER@$ip:$p"); done
  mkdir -p "$dest"
  scp -q -r "${SSH_OPTS[@]}" "${src[@]}" "$dest"
}

# autologon on|off|status: Windows' own automatic sign-in for the lab account (windows/autologon.ps1). The password goes
# from the state folder's file straight to ssh's standard input: never into a variable, an argument or a guest file.
cmd_autologon() {
  local action="${1:-}" ip ps1='C:/icesuite-lab/autologon.ps1'
  case "$#:$action" in
    1:on|1:off|1:status) ;;
    *) echo "usage: autologon on|off|status (only for $WIN_GUEST)" >&2; exit 2 ;;
  esac
  [[ "$WIN_USER" =~ ^[A-Za-z0-9_-]+$ ]] || die "refused: WIN_USER must be a local account's plain name"
  exists || die "$WIN_GUEST does not exist: run build"
  [ "$(state)" = running ] || die "$WIN_GUEST is not running: run up first"
  ip="$(ip_of)"; [ -n "$ip" ] || die "no address yet"
  [ "$action" != on ] || [ -s "$STATE/password" ] || die "no password kept in the state folder: the guest was built elsewhere"
  gssh 'New-Item -ItemType Directory -Force C:\icesuite-lab | Out-Null' </dev/null
  gscp "$ROOT/windows/autologon.ps1" "$ps1"
  # One PowerShell, sshd's own: a nested one could find standard input already read. $input is read there if so.
  autologon_ssh() {
    ssh "${SSH_OPTS[@]}" "$WIN_USER@$ip" "\$AutologonLines = @(\$input); Set-ExecutionPolicy -Scope Process Bypass -Force; & '$ps1' $1 '$WIN_USER' '$WIN_HOSTNAME'; exit \$LASTEXITCODE"
  }
  if [ "$action" = on ]; then
    autologon_ssh check </dev/null   # the right guest and a local account, before the password is sent
    autologon_ssh on < "$STATE/password"
  else
    autologon_ssh "$action" </dev/null
  fi
}

# desktop [--timeout SECONDS] CMD: PowerShell like `ssh CMD`, but in the lab account's signed-in session, which has a
# desktop (windows/desktop.ps1). The command travels as base64, so its quotes and dollar signs need no care.
cmd_desktop() {
  local secs=600 ip cmd
  [ "${1:-}" != --timeout ] || { secs="${2:-}"; shift 2 || true; }
  [[ "$secs" =~ ^[1-9][0-9]{0,4}$ ]] && [ $# -ge 1 ] && [ -n "$*" ] || { echo "usage: desktop [--timeout SECONDS] CMD" >&2; exit 2; }
  cmd="$(printf '%s' "$*" | base64 -w0)"
  (( ${#cmd} <= 24000 )) || die "the command is too long for one line: put a script in the guest and run that"
  [ "$(state)" = running ] || die "$WIN_GUEST is not running: run up first"
  ip="$(ip_of)"; [ -n "$ip" ] || die "no address yet"
  gssh 'New-Item -ItemType Directory -Force C:\icesuite-lab | Out-Null' </dev/null
  gscp "$ROOT/windows/desktop.ps1" 'C:/icesuite-lab/desktop.ps1'
  gssh "Set-ExecutionPolicy -Scope Process Bypass -Force; & 'C:/icesuite-lab/desktop.ps1' '$WIN_USER' '$WIN_HOSTNAME' $secs '$cmd'; exit \$LASTEXITCODE" </dev/null
}

# usb attach HOST:PORT | usb detach: a USB device another lab guest offers with usbredirect, live only (--live), so the
# saved definition never changes. QEMU connects outwards; no port opens on the host.
usb_attached() { # HOST PORT of each device attached this way (the guest's SPICE redirection is not one)
  V dumpxml "$WIN_GUEST" | python3 -c '
import sys, xml.etree.ElementTree as ET
for d in ET.parse(sys.stdin).iterfind("devices/redirdev[@type=\"tcp\"]"):
    s = d.find("source"); print(s.get("host"), s.get("service"))'
}
in_lab_net() { # in_lab_net ADDRESS: a guest's address on WIN_NET, not the host's own
  V net-dumpxml "$WIN_NET" | python3 -c '
import ipaddress, sys, xml.etree.ElementTree as ET
a = ipaddress.ip_address(sys.argv[1])
for ip in ET.parse(sys.stdin).iterfind("ip"):
    n = ipaddress.ip_interface(ip.get("address") + "/" + (ip.get("netmask") or ip.get("prefix") or "32"))
    if a in n.network and a not in (n.ip, n.network.network_address, n.network.broadcast_address): sys.exit(0)
sys.exit(1)' "$1" 2>/dev/null
}
usb_device() { # usb_device attach|detach HOST PORT; virsh finds the device to detach by the same XML
  local f rc=0; f="$(mktemp)"
  printf "<redirdev bus='usb' type='tcp'>\n  <source mode='connect' host='%s' service='%s'/>\n  <protocol type='raw'/>\n</redirdev>\n" "$2" "$3" > "$f"
  LC_ALL=C V "$1-device" "$WIN_GUEST" "$f" --live 2>&1 || rc=$?
  rm -f "$f"; return "$rc"
}
usb_attach() {
  local host="${1%:*}" port="${1##*:}" now out
  [[ "$1" =~ ^[0-9]+(\.[0-9]+){3}:[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) || { echo "usage: usb attach HOST:PORT (an IPv4 address on the lab's network)" >&2; exit 2; }
  in_lab_net "$host" || die "refused: $host is not a guest's address on the lab's network ($WIN_NET)"
  [ "$(state)" = running ] || die "$WIN_GUEST is not running: run up first"
  now="$(usb_attached)"; [ -z "$now" ] || die "refused: ${now/ /:} is attached already; run usb detach first"
  if ! out="$(usb_device attach "$host" "$port")"; then
    case "$out" in
      *"Connection refused"*) die "connection refused: nothing offers a device on $host:$port. usbredirect ends with each connection, so start it again in that guest before every attach" ;;
      *) die "attach failed: $out" ;;
    esac
  fi
  [ "$(usb_attached)" = "$host $port" ] || die "virsh reported success, but the running guest shows no device from $host:$port"
  say "attached the USB device from $host:$port (Windows lists it within about 10 seconds; gone after usb detach or down)"
}
usb_detach() {
  local host port out
  [ "$(state)" = running ] || { say "not running, so no USB device is attached"; return 0; }
  read -r host port <<< "$(usb_attached)"
  [ -n "$host" ] || { say "no USB device attached"; return 0; }
  out="$(usb_device detach "$host" "$port")" || die "detach failed: $out"
  for _ in $(seq 20); do [ -n "$(usb_attached)" ] || { say "detached the USB device from $host:$port"; return 0; }; sleep 0.5; done
  die "the USB device from $host:$port is still attached after 10 s"
}
cmd_usb() {
  case "$#:${1:-}" in
    2:attach) usb_attach "$2" ;;
    1:detach) usb_detach ;;
    *) echo "usage: usb attach HOST:PORT | usb detach" >&2; exit 2 ;;
  esac
}

# Which guests count, and the rule for one more: lib/cap.sh.
check_cap() { cap_look "$WIN_RAM_MB" || die "$(cap_refusal "$WIN_RAM_MB")"; }
check_space() { # installed and provisioned, the thin disk holds about 45 GB
  # shellcheck disable=SC1091
  . "$ROOT/lib/space.sh"; space_check "$WIN_POOL" "$WIN_URI" "${WIN_EXPECT_GB:-45}" "building $WIN_GUEST" || exit 1
}
wait_for() { # wait_for SECONDS DESCRIPTION COMMAND...
  local secs="$1" what="$2"; shift 2; local end=$((SECONDS + secs))
  until "$@" >/dev/null 2>&1; do (( SECONDS < end )) || die "timed out waiting for $what"; sleep 15; done
}

# The install ISO, as a path in the install-media pool's folder (read straight from the folder, so a file the
# owner just put there needs no pool refresh). Sets ISO, IMAGE_KEY/IMAGE_VALUE and PRODUCT_KEY for the answer file.
pick_iso() { # pick_iso [FILE]
  local dir; dir="$(V pool-dumpxml "$WIN_ISO_POOL" 2>/dev/null | sed -n 's|.*<path>\(.*\)</path>.*|\1|p' | head -1)"
  [ -n "$dir" ] || die "no install-media pool $WIN_ISO_POOL"
  if [ -n "${1:-}" ]; then
    ISO="$dir/$(basename "$1")"
    [ "${1#/}" = "$1" ] || [ "$(realpath "$1")" = "$(realpath "$ISO")" ] || die "put the ISO in the $WIN_ISO_POOL pool's folder ($dir), then build --iso $(basename "$1")"
  elif [ "$WIN_MEDIA" = eval ]; then
    ISO="$(find "$dir" -maxdepth 1 -type f -name '*.iso' 2>/dev/null | grep -E "$WIN_EVAL_ISO_PATTERN" | sort | tail -1 || true)"
    [ -n "$ISO" ] || die "no Windows 11 Enterprise evaluation ISO in $dir: download it from Microsoft's Evaluation Center into that folder (docs/LAB.md), or build --iso FILE"
  else
    ISO="$dir/$WIN_RETAIL_ISO"
  fi
  [ -r "$ISO" ] || die "can't read $ISO"
  if [[ "$(basename "$ISO")" =~ $WIN_EVAL_ISO_PATTERN ]]; then   # one image, no key: the 90-day evaluation
    MEDIA="eval"; IMAGE_KEY=/IMAGE/INDEX; IMAGE_VALUE=1; PRODUCT_KEY=""
  else                                                           # Pro with the generic key: installs, never activates
    MEDIA="retail"; IMAGE_KEY=/IMAGE/NAME; IMAGE_VALUE="$WIN_RETAIL_EDITION"
    PRODUCT_KEY="        <ProductKey><Key>VK7JG-NPHTM-C97JM-9MPGT-3V66T</Key><WillShowUI>OnError</WillShowUI></ProductKey>"
  fi
}

cmd_build() {
  exists && die "$WIN_GUEST exists; 'destroy' it first to rebuild"
  command -v xorriso >/dev/null || die "xorriso not installed"
  [ -f "$KEY" ] || die "no SSH public key at $KEY"
  [ "${1:-}" = --iso ] && { [ -n "${2:-}" ] || die "usage: build [--iso FILE]"; }
  pick_iso "${2:-}"
  V vol-info --pool "$WIN_ISO_POOL" "$WIN_VIRTIO_ISO" >/dev/null || die "virtio ISO $WIN_VIRTIO_ISO not in pool $WIN_ISO_POOL"
  check_cap; check_space
  mkdir -p "$STATE"; chmod 700 "$STATE"
  # The lab account's password: random, alphanumeric (safe in XML), kept only in the host's state folder.
  [ -s "$STATE/password" ] || (umask 077; head -c 512 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-24 > "$STATE/password")
  [ "$(tr -d '\n' < "$STATE/password" | wc -c)" -eq 24 ] || die "could not generate a 24-character password" 
  local tmp; tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' RETURN
  sed -e "s|@@IMAGE_KEY@@|$IMAGE_KEY|; s|@@IMAGE_VALUE@@|$IMAGE_VALUE|; s|@@PRODUCT_KEY@@|$PRODUCT_KEY|; s|@@HOSTNAME@@|$WIN_HOSTNAME|; s|@@USER@@|$WIN_USER|g; s|@@PASSWORD@@|$(cat "$STATE/password")|g" \
    "$ROOT/windows/autounattend.xml.in" > "$tmp/autounattend.xml"
  cp "$ROOT/windows/firstlogon.ps1" "$tmp/firstlogon.ps1"; cp "$KEY" "$tmp/host_key.pub"
  xorriso -as mkisofs -quiet -J -r -V UNATTEND -o "$tmp/unattend.iso" "$tmp/autounattend.xml" "$tmp/firstlogon.ps1" "$tmp/host_key.pub"
  local uvol="$WIN_GUEST-unattend.iso"
  V vol-delete --pool "$WIN_POOL" "$uvol" >/dev/null 2>&1 || true
  V vol-create-as "$WIN_POOL" "$uvol" "$(stat -c %s "$tmp/unattend.iso")" --format raw >/dev/null
  V vol-upload --pool "$WIN_POOL" "$uvol" "$tmp/unattend.iso"
  V vol-create-as "$WIN_POOL" "$WIN_GUEST.qcow2" "${WIN_DISK_GB}G" --format qcow2 >/dev/null
  say "installing Windows 11 ($MEDIA: $(basename "$ISO")) unattended into $WIN_GUEST (watch it in Virtual Machine Manager)"
  [ "$MEDIA" = eval ] && say "the evaluation runs 90 days: rebuild (destroy, build, provision) before it expires"
  virt-install --connect "$WIN_URI" --name "$WIN_GUEST" --osinfo win11 \
    --vcpus "$WIN_VCPUS" --memory "$WIN_RAM_MB" --cpu host-passthrough \
    --boot uefi,firmware.feature0.name=secure-boot,firmware.feature0.enabled=yes,firmware.feature1.name=enrolled-keys,firmware.feature1.enabled=yes \
    --tpm emulator,model=tpm-crb,version=2.0 \
    --disk "vol=$WIN_POOL/$WIN_GUEST.qcow2,bus=virtio,discard=unmap" \
    --disk "path=$ISO,device=cdrom,bus=sata,readonly=on" \
    --disk "vol=$WIN_ISO_POOL/$WIN_VIRTIO_ISO,device=cdrom,bus=sata,readonly=on" \
    --disk "vol=$WIN_POOL/$uvol,device=cdrom,bus=sata,readonly=on" \
    --network "network=$WIN_NET,model=virtio" --graphics spice,listen=none --video qxl \
    --channel spicevmc --metadata "description=IceSuite Windows 11 development guest (icesuite-lab WS1)" \
    --noautoconsole --wait 0 >/dev/null
  # Windows Setup boots from the DVD only after a key press at "Press any key to boot from CD": send a few.
  for _ in 1 2 3 4 5; do sleep 3; V send-key "$WIN_GUEST" KEY_ENTER >/dev/null 2>&1 || true; done
  cmd_finish
}

cmd_finish() { # wait for setup and first logon, then remove the answer-file disc (it holds the password)
  local uvol="$WIN_GUEST-unattend.iso"
  say "waiting for setup, first logon and OpenSSH (up to 90 min)"
  wait_for 5400 "SSH on the guest" probe 'if (Test-Path C:\icesuite-lab\firstlogon.done) { exit 0 } else { exit 1 }'
  local dev; dev="$(V domblklist "$WIN_GUEST" | awk -v v="$uvol" '$2 ~ v {print $1}')"
  [ -z "$dev" ] || V change-media "$WIN_GUEST" "$dev" --eject --config --live >/dev/null 2>&1 || true
  V vol-delete --pool "$WIN_POOL" "$uvol" >/dev/null 2>&1 || true
  say "built: $(gssh '(Get-CimInstance Win32_OperatingSystem).Caption')"
}

cmd_provision() {
  local args=(-QtVersion "$WIN_QT_VERSION" -Jdk "$WIN_JDK" -GradleVersion "$WIN_GRADLE_VERSION" -DotnetChannels "'$(echo "$WIN_DOTNET_CHANNELS" | tr ' ' ',')'")
  gssh 'New-Item -ItemType Directory -Force C:\icesuite-lab | Out-Null'
  gscp "$ROOT/windows/provision.ps1" 'C:/icesuite-lab/provision.ps1'
  gssh "powershell -NoProfile -ExecutionPolicy Bypass -File C:\\icesuite-lab\\provision.ps1 ${args[*]}"
}

cmd_check() {
  gscp "$ROOT/windows/check.ps1" 'C:/icesuite-lab/check.ps1'
  gssh "powershell -NoProfile -ExecutionPolicy Bypass -File C:\\icesuite-lab\\check.ps1 -QtVersion $WIN_QT_VERSION"
}

cmd_up() {
  exists || die "$WIN_GUEST does not exist: run build"
  [ "$(state)" = running ] && { say "running at $(ip_of)"; return; }
  check_cap; V start "$WIN_GUEST" >/dev/null
  wait_for 600 "SSH on the guest" probe 'exit 0'; say "running at $(ip_of)"
}

# updates: is Windows installing updates? windows/updates.ps1 is asked over SSH and on the signed-in desktop; each has
# questions only it may ask. Sets UPDATES (quiet, installing, restart or unknown) and UPDATES_WHY. "quiet" takes both
# answers in words and as exit code; anything refused, cut off or missing is "unknown".
UPDATES='' UPDATES_WHY=''
updates_part() { # updates_part machine|windows-update
  local ps1='C:/icesuite-lab/updates.ps1'
  SSH_OPTS+=(-o ServerAliveInterval=10 -o ServerAliveCountMax=3)   # in a subshell: a dead connection ends by itself
  case "$1" in
    machine)
      gssh 'New-Item -ItemType Directory -Force C:\icesuite-lab | Out-Null' </dev/null && gscp "$ROOT/windows/updates.ps1" "$ps1" </dev/null || return 255
      gssh "Set-ExecutionPolicy -Scope Process Bypass -Force; & '$ps1' machine; exit \$LASTEXITCODE" </dev/null ;;
    windows-update) cmd_desktop --timeout 60 "& '$ps1' windows-update" ;;
  esac
}
ask_updates() {
  local part rc out line word='' why words=' '
  UPDATES_WHY=''
  for part in machine windows-update; do
    rc=0; out="$( (updates_part "$part") 2>&1 | tr -d '\r')" || rc=$?
    line="$(grep '^updates: ' <<< "$out" | tail -1)" || true
    case "$rc:$line" in
      "0:updates: quiet") word=quiet why='' ;;
      "10:updates: installing"*|"11:updates: restart"*|"12:updates: unknown"*)
        line="${line#updates: }"; word="${line%% *}"; why="${line#"$word"}"; why="${why# (}"; why="${why%)}" ;;
      *) word=unknown; why="$(grep . <<< "$out" | tail -1)" || why="no answer, exit $rc"; why="$part: $why" ;;
    esac
    words+="$word "; [ -z "$why" ] || UPDATES_WHY+="${UPDATES_WHY:+; }$why"
  done
  for word in installing restart unknown quiet; do [[ "$words" != *" $word "* ]] || { UPDATES="$word"; return 0; }; done
}
cmd_updates() { # for scripts: 0 quiet, 10 installing, 11 waiting for a restart, 12 don't know; only 0 is good enough for a power cut
  [ $# -eq 0 ] || { echo "usage: updates" >&2; exit 2; }
  [ "$(state)" = running ] || die "$WIN_GUEST is not running"
  ask_updates
  case "$UPDATES" in
    quiet) say "Windows is not installing updates"; exit 0 ;;
    installing) say "Windows is installing: $UPDATES_WHY"; exit 10 ;;
    restart) say "Windows waits for a restart: $UPDATES_WHY"; exit 11 ;;
    *) say "don't know whether Windows is installing updates: $UPDATES_WHY"; exit 12 ;;
  esac
}
WIN_UPDATE_WAIT_MIN="${WIN_UPDATE_WAIT_MIN:-30}"   # how long down waits for an installation, and for a shutdown that finishes one
still_on() { # still_on WHAT: down gave up, and asking again soon would not help
  echo "win11-dev: THE GUEST IS STILL ON: $WIN_GUEST, $1. It keeps its guest place and $WIN_RAM_MB MB of memory. Shut it down later with: icesuite labkit win down" >&2
  exit 76
}
down_updates() { # before a shutdown: waits for an installation it has seen. Sets DOWN_TRIES, 5 s each, for the shutdown.
  local end seen='' said='' now
  DOWN_TRIES=60; end=$((SECONDS + WIN_UPDATE_WAIT_MIN * 60))
  while [ "$(state)" = running ]; do
    ask_updates; now="$UPDATES"
    case "$now" in
      installing) seen=1; [ "$said" = "$now" ] || say "Windows is installing ($UPDATES_WHY): waiting up to $WIN_UPDATE_WAIT_MIN min before the shutdown" ;;
      unknown)
        [ -n "$seen" ] || { say "don't know whether Windows is installing updates ($UPDATES_WHY): shutting down all the same"; return 0; }
        [ "$said" = "$now" ] || say "no answer from Windows now ($UPDATES_WHY); it was installing before, so the wait goes on" ;;
      restart) say "Windows waits for a restart ($UPDATES_WHY)"; seen=1; break ;;
      *) [ -z "$seen" ] || say "the installation is over"; break ;;
    esac
    said="$now"
    (( SECONDS < end )) || still_on "Windows was still installing updates after $WIN_UPDATE_WAIT_MIN min, so it was not asked to shut down"
    sleep 30
  done
  [ -z "$seen" ] || { DOWN_TRIES=$((WIN_UPDATE_WAIT_MIN * 12)); (( DOWN_TRIES >= 60 )) || DOWN_TRIES=60; say "Windows may finish an update while it shuts down: allowing $((DOWN_TRIES / 12)) min, and never switching it off"; }
}

# Returns only once the guest is off (or was never built); anything else is an error. 76: it is still on and busy with an
# update, so nobody should try again at once.
cmd_down() {
  local s DOWN_TRIES=60
  if missing; then say "$WIN_GUEST is not built"; return 0; fi
  [ "$(state)" = "shut off" ] && { rm -f "$STATE/visit/kept"; say "already shut off"; return; }
  [ "$(state)" != running ] || down_updates
  [ "$(state)" != running ] || (usb_detach) || say "going on with the shutdown; the USB device goes with it"
  # Windows often ignores the ACPI power button with a user logged on: ask it over SSH first
  [ "$(state)" = "shut off" ] || probe 'shutdown /s /t 0 /f /d p:0:0' >/dev/null 2>&1 || V shutdown "$WIN_GUEST" >/dev/null || true
  for _ in $(seq "$DOWN_TRIES"); do [ "$(state)" = "shut off" ] && { rm -f "$STATE/visit/kept"; say "shut off"; return; }; sleep 5; done
  (( DOWN_TRIES == 60 )) || still_on "$((DOWN_TRIES / 12)) min after it was asked to shut down; it may be finishing an update, so don't switch it off"
  s="$(state)" || true
  die "THE GUEST IS STILL ON (${s:-state unknown}) 5 min after it was asked to shut down, and no visit has it; check it in Virtual Machine Manager"
}

cmd_destroy() {
  if missing; then say "nothing to destroy"; return; fi
  [ "$(state)" = "shut off" ] || V destroy "$WIN_GUEST" >/dev/null
  V undefine "$WIN_GUEST" --nvram --tpm >/dev/null
  V vol-delete --pool "$WIN_POOL" "$WIN_GUEST.qcow2" >/dev/null 2>&1 || true
  V vol-delete --pool "$WIN_POOL" "$WIN_GUEST-unattend.iso" >/dev/null 2>&1 || true
  rm -f "$STATE/known_hosts"; say "destroyed (the password in $STATE is reused by the next build)"
}

# shellcheck source=windows/visit.sh
. "$ROOT/windows/visit.sh"
# shellcheck source=windows/copy.sh
. "$ROOT/windows/copy.sh"

# Bash reads a script while it runs. The body is one function, called on a last line that ends in exit, so an edit of
# this file never reaches a command that is already running.
main() {
  local c
  c="${1:-status}"; shift || true
  case "$c" in
    build) cmd_build "$@" ;;
    finish) cmd_finish ;;
    provision) visit_free; cmd_provision ;;
    check) visit_free; cmd_check ;;
    up) visit_free; cmd_up ;;
    down) visit_free; visit_may_end "$@"; cmd_down ;;
    destroy) visit_free; visit_may_end "$@"; cmd_destroy ;;
    copy) cmd_copy "$@" ;;
    visit) cmd_visit "$@" ;;
    status) exists && echo "$WIN_GUEST: $(state) $(ip_of)" || echo "$WIN_GUEST: not built"; visit_status ;;
    ip) ip_of ;;
    count-guests) count_suite ;;   # names on stdin: how many count toward the cap (for the tests)
    ssh) gssh "$@" ;;
    put) cmd_put "$@" ;;
    get) cmd_get "$@" ;;
    autologon) case "${1:-}" in on|off) visit_free ;; esac; cmd_autologon "$@" ;;
    usb) cmd_usb "$@" ;;
    desktop) cmd_desktop "$@" ;;
    updates) cmd_updates "$@" ;;
    view) exists && virt-manager --connect "$WIN_URI" --show-domain-console "$WIN_GUEST" >/dev/null 2>&1 & ;;
    *) sed -n '2,17p' "$0"; exit 2 ;;
  esac
}
main "$@"; exit
