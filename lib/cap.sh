# shellcheck shell=bash
# cap.sh — which guests count toward the IceSuite limit, and whether one more may start. Sourced by win11-dev.sh and
# visit/lab-visit.sh, and used by labkit's hw av up, so all decide by the same list and the same rule. The caller sets CAP_GUEST, its own guest,
# which never counts.

# --- guest count: the same text in icesuite-devkit's tools/lab.sh, whose tests compare the two ---
# The guests that count toward the cap: IceSuite's own names (lib/guests.mjs SUITE_GUESTS, plus LAB_SUITE_GUESTS),
# less other projects' guests (OTHER_GUESTS, plus LAB_MAX_GUESTS_IGNORE and machine.json's lab.maxGuestsIgnore).
suite_patterns() { echo "lab-ice* lab-audiocaps-* lab-displaycaps-* lab-inputcaps-* lab-jfsso-* themeable-* argosy-lab-* ${LAB_SUITE_GUESTS:-}"; }
ignore_patterns() {
  local m="${XDG_CONFIG_HOME:-$HOME/.config}/icesuite/machine.json"
  echo "lab-ti-* lab-jobs-* lab-tick-tock-* lab-th-* lab-altered-* lab-hookfix-* ${LAB_MAX_GUESTS_IGNORE:-}"
  [ -r "$m" ] && python3 -c 'import json,sys; print(" ".join(json.load(open(sys.argv[1])).get("lab", {}).get("maxGuestsIgnore", [])))' "$m" 2>/dev/null || true
}
suite_only() { # names on stdin -> those that count (CAP_GUEST itself never does)
  local pats=() incl=() g p hit skip
  read -r -a pats <<< "$(ignore_patterns | tr '\n' ' ')"
  read -r -a incl <<< "$(suite_patterns)"
  while read -r g; do
    [ -n "$g" ] && [ "$g" != "$CAP_GUEST" ] || continue
    hit=0; skip=0
    # shellcheck disable=SC2053 # the patterns are meant to match
    for p in "${incl[@]}"; do [[ "$g" == $p ]] && hit=1; done
    # shellcheck disable=SC2053
    for p in "${pats[@]}"; do [[ "$g" == $p ]] && skip=1; done
    if (( hit && ! skip )); then echo "$g"; fi
  done
}
guest_processes() { # the names of all guests whose QEMU runs here, libvirt's or not (hw av's is a plain one)
  ps -eo args= | sed -n 's/^[^ ]*qemu[^ ]* .*-name \(guest=\)\{0,1\}\([^, ]*\).*/\2/p'
}
virsh_guests() { # virsh_guests URI: the guests holding memory there; fails, and names the URI, if it gives no answer
  local names err
  names="$(LC_ALL=C virsh -c "$1" list --name 2>/dev/null)" && { echo "$names"; return 0; }
  # A local libvirt that isn't there has no guests to list; what runs all the same is found by its process.
  if [[ "$1" == qemu:///* ]]; then
    command -v virsh >/dev/null || return 0
    err="$(LC_ALL=C virsh -c "$1" list --name 2>&1 >/dev/null)" || true
    [[ ! "$err" =~ "No such file or directory"|"no connection driver available"|"Cannot find '"[^\']*"' in path" ]] || return 0
  fi
  echo "virsh gives no answer on $1" >&2; return 1
}
suite_running() { # suite_running [URI]: the guests that count, of this computer's system and user; or of another host's URI
  local u names='' more uris=(qemu:///system qemu:///session)
  case "${1:-}" in ''|qemu:///*) ;; *:///*) uris+=("$1") ;; *) uris=("$1") ;; esac
  for u in "${uris[@]}"; do more="$(virsh_guests "$u")" || return 1; names+="$more"$'\n'; done
  if [ ${#uris[@]} -gt 1 ]; then while read -r more; do grep -qxF -- "$more" <<< "$names" || names+="$more"$'\n'; done < <(guest_processes); fi
  suite_only <<< "$names"
}
suite_active() { local names; names="$(suite_running "$@")" || return 1; grep -c . <<< "$names" || true; } # how many; fails like suite_running
# --- end of guest count ---
count_suite() { suite_only | wc -l; }   # names on stdin -> how many count
lab_setting() { # lab_setting VARIABLE KEY DEFAULT: the environment, else machine.json's lab.KEY, else the default (as devkit does)
  local m="${XDG_CONFIG_HOME:-$HOME/.config}/icesuite/machine.json" v="${!1:-}"
  [ -n "$v" ] || v="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("lab", {}).get(sys.argv[2], ""))' "$m" "$2" 2>/dev/null)" || true
  [[ "$v" =~ ^[0-9]+$ ]] || v="$3"
  echo "$v"
}
# The guest limit and the memory rule of devkit's lab.sh (check_guests, check_ram): under maxGuests, and the reserve
# still free after this guest. A guest beyond the third also needs 32 GB available (the owner, 31 Dec).
# Sets CAP_N of CAP_MAX guests (CAP_NAMES), CAP_AVAIL MB, CAP_NEED MB and CAP_RESERVE MB; fails if this guest may not
# start now. Guests that can't be counted are a refusal too, with the reason in CAP_WHY.
cap_look() { # cap_look RAM_MB
  CAP_WHY='' CAP_N=0; CAP_MAX="$(lab_setting LAB_MAX_GUESTS maxGuests 3)"; CAP_RESERVE="$(lab_setting LAB_HOST_RESERVE_MB hostReserveMb 4096)"
  CAP_AVAIL="$(awk '/^MemAvailable/ {print int($2/1024)}' "${LAB_MEMINFO:-/proc/meminfo}")"
  CAP_NEED=$(( $1 + CAP_RESERVE ))
  CAP_NAMES="$(suite_running 2>&1)" || { CAP_WHY="$CAP_NAMES" CAP_NAMES=''; return 1; }
  CAP_N="$(grep -c . <<< "$CAP_NAMES")" || true
  (( CAP_N < 3 || CAP_NEED >= 32768 )) || CAP_NEED=32768
  (( CAP_N < CAP_MAX && CAP_AVAIL >= CAP_NEED ))
}
cap_refusal() { # cap_refusal RAM_MB: why cap_look just refused, as one line
  if [ -n "$CAP_WHY" ]; then echo "$CAP_WHY, so the running guests can't be counted"
  elif (( CAP_N >= CAP_MAX )); then echo "guest limit: $CAP_N IceSuite guests already active (cap $CAP_MAX; not counted: $(ignore_patterns | tr '\n' ' ')); shut one down first"
  elif (( CAP_N >= 3 && CAP_AVAIL < 32768 )); then echo "guest limit: $CAP_N IceSuite guests already active, and one more needs 32768 MB available; there are $CAP_AVAIL MB"
  else echo "not enough host RAM: $CAP_AVAIL MB available, the guest wants $1 MB, reserve $CAP_RESERVE MB"; fi
}
