# shellcheck shell=bash
# copy.sh — `win copy`: a cold copy of the Windows guest's disk in the lab's pool, and the way back. Sourced by
# win11-dev.sh after visit.sh, whose lock it takes: nothing starts the guest through this script meanwhile.
# The copy is made byte for byte through libvirt and read back; its SHA-256 is kept in $COPY_DIR. A copy without one
# was never finished. The firmware variables and the TPM state belong to root: `make` prints the command for them.
COPY_DIR="$STATE/copies"
COPY_MIN_FREE_GB=100   # the coordinating session's floor for making a copy

copy_sum() { V vol-download --pool "$WIN_POOL" "$1" /dev/stdout | sha256sum | cut -d' ' -f1; }
copy_has() { V vol-info --pool "$WIN_POOL" "$1" >/dev/null 2>&1; }
copy_folder() { V pool-dumpxml "$WIN_POOL" | sed -n 's|.*<path>\(.*\)</path>.*|\1|p' | head -1; }
copy_stat() { stat -c '%s %Y' "$(copy_folder)/$1"; }
copy_bytes() { # copy_bytes FROM TO: a new volume with the same bytes; sets COPY_SUM to what was read
  local tmp p rc=0; tmp="$(mktemp -d)"; mkfifo "$tmp/pipe"
  if V vol-create-as "$WIN_POOL" "$2" "${WIN_DISK_GB}G" --format qcow2 >/dev/null; then
    sha256sum < "$tmp/pipe" > "$tmp/sum" & p=$!
    V vol-download --pool "$WIN_POOL" "$1" /dev/stdout | tee "$tmp/pipe" | V vol-upload --pool "$WIN_POOL" "$2" /dev/stdin || rc=1
    wait "$p" || rc=1
    COPY_SUM="$(cut -d' ' -f1 "$tmp/sum")"
  else rc=1; fi
  rm -f "${tmp:?}/pipe" "${tmp:?}/sum"; rmdir "$tmp"
  return "$rc"
}
copy_lock() { # alone with the guest, which is off
  visit_open
  flock -n "$VISIT_FD" || die "refused: the guest belongs to $(visit_who)"
  echo "a cold copy (process $$, since $(date '+%F %T'))" > "$VISIT_DIR/who"
  trap 'rm -f "${VISIT_DIR:?}/who"' EXIT
  [ "$(state)" = "shut off" ] || die "refused: $WIN_GUEST is $(state), and a cold copy needs it shut off"
}
copy_name() { # copy_name NAME: only a copy this command made
  [[ "${1:-}" =~ ^"$WIN_GUEST"\.cold-[0-9]{8}$ ]] || die "not a cold copy of $WIN_GUEST: ${1:-(no name)}; see win copy list"
  copy_has "$1.qcow2" || die "no such copy: $1"
}

copy_make() {
  local name free disk="$WIN_GUEST.qcow2" before uuid folder
  name="$WIN_GUEST.cold-$(date +%Y%m%d)"
  copy_lock; visit_disk
  ! copy_has "$name.qcow2" || die "$name exists already"
  folder="$(copy_folder)"; free="$(df -B1G --output=avail "$folder" | tail -1 | tr -d ' ')"
  (( free >= COPY_MIN_FREE_GB )) || die "refused: $free GB free in $WIN_POOL, a copy needs $COPY_MIN_FREE_GB GB"
  # shellcheck disable=SC1091
  . "$ROOT/lib/space.sh"; space_check "$WIN_POOL" "$WIN_URI" "$(( $(stat -c %s "$folder/$disk") / 1073741824 + 1 ))" "a cold copy" || exit 1
  mkdir -p "$COPY_DIR"; rm -f "${COPY_DIR:?}/${name:?}.sha256"; before="$(copy_stat "$disk")"
  say "copying the disk to $name.qcow2, then reading it back"
  if ! copy_bytes "$disk" "$name.qcow2" || [ "$(copy_sum "$name.qcow2")" != "$COPY_SUM" ] ||
     [ "$(state)" != "shut off" ] || [ "$(copy_stat "$disk")" != "$before" ]; then
    V vol-delete --pool "$WIN_POOL" "$name.qcow2" >/dev/null || say "delete the unfinished copy: win copy delete $name"
    die "the copy failed, differs from the disk, or the disk changed meanwhile: no copy was kept"
  fi
  V dumpxml --inactive "$WIN_GUEST" > "$COPY_DIR/$name.xml"; echo "$COPY_SUM" > "$COPY_DIR/$name.sha256"
  uuid="$(V domuuid "$WIN_GUEST" | head -1)"
  say "copied: $name (SHA-256 $COPY_SUM)"
  say "the firmware variables and the TPM state are root's and NOT in it. The owner can add them now, while the guest is off:"
  echo "  sudo sh -c 'umask 077; tar -C / -cf \"$folder/$name.state.tar\" \"var/lib/libvirt/qemu/nvram/${WIN_GUEST}_VARS.fd\" \"var/lib/libvirt/swtpm/$uuid\"'"
}
copy_restore() { # the guest's disk becomes the copy again; the copy stays
  local name="${1:-}" disk="$WIN_GUEST.qcow2" want
  copy_name "$name"; copy_lock
  want="$(cat "$COPY_DIR/$name.sha256" 2>/dev/null)" || die "refused: no checksum for $name, so it was never finished"
  say "checking the copy before the guest's disk is replaced"
  [ "$(copy_sum "$name.qcow2")" = "$want" ] || die "refused: $name is damaged; the guest's disk is unchanged"
  ! copy_has "$disk" || V vol-delete --pool "$WIN_POOL" "$disk" >/dev/null
  copy_bytes "$name.qcow2" "$disk" && [ "$(copy_sum "$disk")" = "$want" ] || die "the restore failed and the guest's disk is not usable; the copy is unharmed: run it again"
  say "restored the disk from $name; the copy is still there"
  [ ! -e "$(copy_folder)/$name.state.tar" ] || { say "its firmware variables and TPM state, by the owner, while the guest is off:"; echo "  sudo tar -C / -xpf \"$(copy_folder)/$name.state.tar\""; }
}
copy_delete() {
  local folder name="${1:-}"
  copy_name "$name"; visit_open
  flock -n "$VISIT_FD" || die "refused: the guest belongs to $(visit_who)"
  folder="$(copy_folder)"
  V vol-delete --pool "$WIN_POOL" "$name.qcow2" >/dev/null
  rm -f "${folder:?}/${name:?}.state.tar" "${COPY_DIR:?}/${name:?}.sha256" "${COPY_DIR:?}/${name:?}.xml"; say "deleted $name"
}
copy_list() {
  local v n
  V vol-list "$WIN_POOL" | awk '{print $1}' | while read -r v; do
    n="${v%.qcow2}"; [[ "$v" == *.qcow2 && "$n" =~ ^"$WIN_GUEST"\.cold-[0-9]{8}$ ]] || continue
    if [ ! -s "$COPY_DIR/$n.sha256" ]; then echo "$n: unfinished, delete it"
    elif [ -e "$(copy_folder)/$n.state.tar" ]; then echo "$n: disk, firmware variables and TPM state"
    else echo "$n: disk only"; fi
  done
}
cmd_copy() {
  case "$#:${1:-}" in
    1:make) exists || die "$WIN_GUEST does not exist"; copy_make ;;
    2:restore) copy_restore "$2" ;;
    2:delete) copy_delete "$2" ;;
    1:list) copy_list ;;
    *) echo "usage: copy make | copy list | copy restore NAME | copy delete NAME" >&2; exit 2 ;;
  esac
}
