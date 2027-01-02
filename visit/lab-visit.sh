#!/usr/bin/env bash
# lab-visit.sh — `icesuite labkit visit`: one unattended visit to a project's own Linux guest. Waits for a guest place,
# memory and disk space, starts the guest, copies the working tree in, runs the steps, fetches the results and shuts the
# guest down, whatever happens. Run from the project's folder. For Windows there is `icesuite labkit win visit`.
#
# The lock, the steps with their time limit, and the second process that shuts the guest down if this one is killed are
# those of windows/visit.sh. What differs is here: the look at the guest, and how it is started, filled and stopped.
set -euo pipefail
PKG="$(cd "$(dirname "$0")/.." && pwd)"
PROJECT="$(realpath "${ICESUITE_ROOT:-$PWD}")"
die() { echo "visit: $*" >&2; exit 1; }
say() { echo "visit: $*"; }

usage() {
  cat <<'U'
usage: icesuite labkit visit --as NAME --results DIR --step NAME=FILE [--step NAME=FILE]... [--role ROLE]
                             [--packages "A B"] [--put PATH]... [--pull PATH]... [--timeout SECONDS] [--wait MINUTES]
  --as NAME          who visits (your session's or project's name); others see it while they wait
  --results DIR      a new or empty folder here, outside the project or ignored by git
  --step NAME=FILE   a bash script, run in the guest in this order; the first that fails ends the visit. A script of the
                     project runs at its place in the copied working tree, any other is copied in beside it
  --role ROLE        the project's guest (main); it has to exist: icesuite lab up ROLE makes it
  --packages "A B"   apt-get update, then install these (only on guests with apt)
  --put PATH         a file or folder to copy in; the steps find it in $VISIT_FILES. May be repeated
  --pull PATH        a file or folder to fetch, from the guest's source folder unless it begins with /. May be repeated.
                     What the steps write to $VISIT_RESULTS is always fetched
  --timeout SECONDS  the longest each step may take (1800)
  --wait MINUTES     the longest to wait for a turn (60)
DIR gets visit.log, times.txt, commit.txt, step-NAME.log, packages-before.txt, packages-after.txt and results/. The logs
leave out the names and addresses of this computer and its user; files you fetch come as they are.
Exit code: 0, that of the first step that failed (124: over its time), 75 when no turn came in time.
The guest is always shut down at the end. There is no --keep, as win visit has, to hand it on to somebody.
U
}
bad() { echo "visit: $*" >&2; usage >&2; exit 2; }

ICESUITE=(icesuite)
[ -z "${ICESUITE_DEVKIT:-}" ] || ICESUITE=("${VISIT_NODE:-node}" "$ICESUITE_DEVKIT/bin/icesuite.mjs")
lab() { (cd "$PROJECT" && "${ICESUITE[@]}" lab "$@"); }
V() { virsh -q -c "$WIN_URI" "$@"; }
exists() { V dominfo "$WIN_GUEST" >/dev/null 2>&1; }
state() { V domstate "$WIN_GUEST" 2>/dev/null | head -1; }

lab_config() { # the project's lab settings, read as devkit's lab.sh reads them: the machine's file, then lab.env
  local env="${LAB_ENV:-}"
  [ -n "$env" ] || env="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("lab", {}).get("env", ""))' "$PROJECT/.icesuite.json" 2>/dev/null)" || true
  env="${env:-lab.env}"; [[ "$env" == /* ]] || env="$PROJECT/$env"
  [ -f "$env" ] || die "no $(basename "$env") in the project's folder"
  export LAB_ENV="$env"
  eval "$(
    m="${LAB_MACHINE_ENV:-${XDG_CONFIG_HOME:-$HOME/.config}/vm-lab/machine.env}"
    # shellcheck disable=SC1090
    { [ ! -f "$m" ] || . "$m"; . "$env"; } >/dev/null
    for v in LAB_PROJECT LAB_URI LAB_KIND LAB_POOL LAB_DEST LAB_USER LAB_AUTO_VIEW; do printf 'CFG_%s=%q\n' "$v" "${!v:-}"; done
  )"
  [ -n "$CFG_LAB_PROJECT" ] || die "$(basename "$env") has no LAB_PROJECT"
  [ "${CFG_LAB_KIND:-vm}" = vm ] || die "a visit needs a virtual machine, and this project's guests are ${CFG_LAB_KIND}"
  WIN_URI="${CFG_LAB_URI:-qemu:///system}"; WIN_POOL="${CFG_LAB_POOL:-VMDisks}"
  [[ "$WIN_URI" =~ ^qemu:///(system|session)$ ]] || die "a visit works with guests of this computer, not $WIN_URI"
  LAB_LOGIN="${CFG_LAB_USER:-lab}"; GUEST_SRC="${CFG_LAB_DEST:-/home/$LAB_LOGIN/src}"; GUEST_DIR="/home/$LAB_LOGIN/lab-visit"
}

mark_time() { echo "$(date '+%F %T')  $*" >> "$RESULTS/times.txt"; }
pool_free() { # GB free on the drive of the lab's pool; fails if that can't be read
  local p f; p="$(V pool-dumpxml "$WIN_POOL" 2>/dev/null | sed -n 's|.*<path>\(.*\)</path>.*|\1|p' | head -1)" && [ -n "$p" ] || return 1
  f="$(df -B1G --output=avail "$p" 2>/dev/null | tail -1 | tr -d ' ')"; [[ "$f" =~ ^[0-9]+$ ]] && echo "$f"
}
running_since() { # when the guest's process began, or nothing
  local p; p="$(pgrep -of -- "-name guest=$WIN_GUEST," 2>/dev/null)" || return 0
  LC_ALL=C date -d "$(LC_ALL=C ps -o lstart= -p "$p")" '+%F %T' 2>/dev/null || true
}

# Shuts the guest down and returns only once it is off. One that ignores the request for 3 minutes is switched off.
cmd_down() {
  local s
  [ "$(state)" = "shut off" ] || V shutdown "$WIN_GUEST" >/dev/null 2>&1 || true
  for _ in $(seq 90); do [ "$(state)" != "shut off" ] || { mark_time "guest off"; say "the guest is off"; return 0; }; sleep 2; done
  say "the guest did not shut down in 3 minutes: switching it off"
  V destroy "$WIN_GUEST" >/dev/null 2>&1 || true
  for _ in $(seq 10); do [ "$(state)" != "shut off" ] || { mark_time "guest off (switched off)"; return 0; }; sleep 1; done
  s="$(state)" || true; echo "the guest is still ${s:-in an unknown state}"; return 1
}

# shellcheck source=windows/visit.sh
lab_load() { # after lab_config: the shared parts, with this guest's own state folder
  local m
  STATE="${XDG_STATE_HOME:-$HOME/.local/state}/icesuite-lab/visit/$WIN_GUEST"
  # shellcheck disable=SC2034 # read by the files sourced here
  CAP_GUEST="$WIN_GUEST" ROOT="$PKG"
  LAB_SUITE_GUESTS="${LAB_SUITE_GUESTS:-} lab-$CFG_LAB_PROJECT-*"   # this project's other guests count, whatever its name
  . "$PKG/lib/cap.sh"; . "$PKG/windows/visit.sh"
  VISIT_PY="$(cat "$PKG/visit/log.py")"; VISIT_DOWN="icesuite lab down $ROLE"; VISIT_DOWN_SECS=900
  m="$(V dominfo "$WIN_GUEST" | awk '/^Max memory/ {print int($3/1024)}')"; GUEST_MB="${m:-4096}"
  # From here on these replace windows/visit.sh's own.
  visit_look() { # one look under the lock: VISIT_TURN is start, or empty with every reason in VISIT_WHY
    local s since free why=() mb
    VISIT_TURN='' VISIT_WHY=''; s="$(state)" || true
    if [ "$s" != "shut off" ]; then
      if [ "$s" != running ]; then VISIT_WHY="guest: $WIN_GUEST is ${s:-in an unknown state (virsh gives no answer)}"; return 0; fi
      since="$(running_since)"; visit_verdict
      if [ "$VISIT_GUEST" = ours ]; then VISIT_WHY="guest: $WIN_GUEST still runs after $(visit_who), which did not shut it down: that takes $VISIT_DOWN"
      else VISIT_WHY="guest: $WIN_GUEST is already running${since:+, since $since}, started outside a visit"; fi
      return 0
    fi
    cap_look "$GUEST_MB" || true
    VISIT_OTHERS="$CAP_N" VISIT_FREE_MB="$CAP_AVAIL" mb="$CAP_AVAIL MB available, $CAP_NEED needed"
    [ -z "$CAP_WHY" ] || why+=("$CAP_WHY, so the running guests can't be counted")
    (( CAP_N < CAP_MAX )) || why+=("no guest place: $CAP_N of $CAP_MAX taken (${CAP_NAMES//$'\n'/ })")
    (( CAP_AVAIL >= CAP_NEED )) || why+=("memory: $mb")
    if ! free="$(pool_free)"; then why+=("disk: can't read the free space of $WIN_POOL")
    elif (( free < FREE_GB )); then why+=("disk: $free GB free in $WIN_POOL, $FREE_GB needed"); fi
    if [ ${#why[@]} = 0 ]; then VISIT_TURN=start; else VISIT_WHY="$(printf '%s; ' "${why[@]}")"; VISIT_WHY="${VISIT_WHY%; }"; fi
  }
  visit_say() { echo "visit: $*"; echo "visit: $*" | python3 -c "$VISIT_PY" clean >> "$VISIT_LOG"; }
}

# One step with its times. visit_step keeps the first failure; a step of the caller also gets a log of its own.
timed() { # timed NAME SECONDS COMMAND...
  local name="$1" secs="$2" t=$SECONDS; shift 2
  mark_time "$name start"; visit_step "$name" "$secs" stop "$@"
  mark_time "$name end, exit $VISIT_RC, $((SECONDS - t)) s"
}
check_disk() { # after every step: others need room on that drive too
  local f; f="$(pool_free)" || { visit_say "can't read the free space of $WIN_POOL"; visit_fail disk 1; return; }
  (( f >= FREE_GB )) || { visit_say "only $f GB free in $WIN_POOL, $FREE_GB needed"; visit_fail disk 1; }
}

guest() { lab exec -r "$ROLE" "$1"; }
wait_ssh() { until guest true >/dev/null 2>&1; do sleep 3; done; }
pkg_list() { # pkg_list before|after: every installed package with its version, kept in the guest until the fetch
  guest "if command -v dpkg-query >/dev/null; then dpkg-query -W -f='\${db:Status-Abbrev} \${Package} \${Version}\n' | sed -n 's/^ii *//p'; else rpm -qa | sort; fi > '$GUEST_DIR/packages-$1.txt'"
}
prepare() { guest "rm -rf '$GUEST_DIR' && mkdir -p '$GUEST_DIR/steps' '$GUEST_DIR/files' '$GUEST_DIR/results'" && pkg_list before; }
install_packages() { guest "sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $PACKAGES"; }
copy_in() {
  local i p tmp
  commit_info > "$RESULTS/commit.txt"   # now, not at the beginning: the visit may have waited an hour
  lab push "$ROLE" || return 1
  for i in "${!STEP_NAMES[@]}"; do
    [ -z "${STEP_TREE[$i]}" ] || continue
    tmp="$(mktemp -d)"; cp -- "${STEP_FILES[$i]}" "$tmp/${STEP_NAMES[$i]}.sh"
    lab put "$tmp/${STEP_NAMES[$i]}.sh" "$GUEST_DIR/steps" "$ROLE" || { rm -rf "${tmp:?}"; return 1; }
    rm -rf "${tmp:?}"
  done
  for p in ${PUTS[@]+"${PUTS[@]}"}; do lab put "$p" "$GUEST_DIR/files" "$ROLE" || return 1; done
}
commit_info() { # what is tested: the commit, and whether the copied working tree differs from it
  local c changes
  c="$(git -C "$PROJECT" rev-parse HEAD 2>/dev/null)" || { echo "commit: none (not a git repository, or an empty one)"; return 0; }
  echo "commit: $c"
  changes="$(git -C "$PROJECT" status --porcelain -- .)" || { echo "uncommitted changes: unknown, git status failed"; return 0; }
  if [ -z "$changes" ]; then echo "uncommitted changes: no"
  else echo "uncommitted changes: YES, $(wc -l <<< "$changes") files, and they were tested:"; echo "$changes"; fi
}
run_step() { # run_step INDEX: the time limit is kept in the guest, which also ends what the script started
  local f="${STEP_TREE[$1]:-$GUEST_DIR/steps/${STEP_NAMES[$1]}.sh}"
  guest "VISIT_FILES='$GUEST_DIR/files' VISIT_RESULTS='$GUEST_DIR/results' timeout -k 10 $SECS bash $(printf %q "$f")"
}
fetch() { # everything is tried, and one failure counts
  local rc=0 p
  pkg_list after || rc=1
  for p in packages-before.txt packages-after.txt; do lab pull "$GUEST_DIR/$p" "$RESULTS" "$ROLE" || rc=1; done
  lab pull "$GUEST_DIR/results/" "$RESULTS/results" "$ROLE" || rc=1
  for p in ${PULLS[@]+"${PULLS[@]}"}; do lab pull "$p" "$RESULTS/results" "$ROLE" || rc=1; done
  return "$rc"
}

main() {
  local as='' wait=60 p n f i end tries=0 ready='' seen=' ' pk=()
  ROLE=main RESULTS='' PACKAGES='' SECS=1800 FREE_GB="${LAB_VISIT_FREE_GB:-50}" PUTS=() PULLS=() STEP_NAMES=() STEP_FILES=() STEP_TREE=()
  while [ $# -gt 0 ]; do
    case "$1" in
      -h|--help|help) usage; exit 0 ;;
      --keep) bad "there is no --keep here: the guest always goes off at the end" ;;
    esac
    [ $# -ge 2 ] || bad "$1 needs a value"
    case "$1" in
      --as) as="$2" ;; --role) ROLE="$2" ;; --results) RESULTS="$(realpath -m -- "$2")" ;; --packages) PACKAGES="$2" ;;
      --timeout) SECS="$2" ;; --wait) wait="$2" ;; --put) PUTS+=("$(realpath -sm -- "$2")") ;; --pull) PULLS+=("$2") ;;
      --step) [[ "$2" == *=* ]] || bad "--step wants NAME=FILE: $2"; STEP_NAMES+=("${2%%=*}"); STEP_FILES+=("$(realpath -m -- "${2#*=}")") ;;
      *) bad "unknown option $1" ;;
    esac
    shift 2
  done
  [ -n "$as" ] || bad "--as is missing"; [ -n "$RESULTS" ] || bad "--results is missing"; [ ${#STEP_NAMES[@]} -gt 0 ] || bad "--step is missing"
  for n in "$as" "$ROLE"; do [[ "$n" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$ ]] || bad "a name is letters, digits, dot, dash and underscore: $n"; done
  [[ "$SECS" =~ ^[1-9][0-9]{0,4}$ && "$wait" =~ ^(0|[1-9][0-9]{0,3})$ && "$FREE_GB" =~ ^(0|[1-9][0-9]{0,4})$ ]] || bad "--timeout, --wait and LAB_VISIT_FREE_GB are whole numbers"
  read -r -a pk <<< "${PACKAGES//$'\n'/ }"
  for p in ${pk[@]+"${pk[@]}"}; do [[ "$p" =~ ^[a-z0-9][a-z0-9.+-]*(:[a-z0-9]+)?(=[A-Za-z0-9.+~:-]+)?$ ]] || bad "not a package name: $p"; done
  PACKAGES="${pk[*]-}"   # checked, and on one line
  for i in "${!STEP_NAMES[@]}"; do
    n="${STEP_NAMES[$i]}" f="${STEP_FILES[$i]}"
    [[ "$n" =~ ^[a-z0-9][a-z0-9-]{0,39}$ ]] || bad "a step's name is small letters, digits and dashes: $n"
    [[ " start boot prepare copy packages fetch disk shutdown $seen" != *" $n "* ]] || bad "a step can't be named $n: used already"
    seen+="$n "
    [ -f "$f" ] && [ -r "$f" ] || die "can't read the script of step $n: $f"
    STEP_TREE[$i]=''
    if [[ "$f" == "$PROJECT"/* ]] && git -C "$PROJECT" rev-parse >/dev/null 2>&1 && ! git -C "$PROJECT" check-ignore -q -- "$f"; then STEP_TREE[$i]="${f#"$PROJECT"/}"; fi
  done
  for p in ${PUTS[@]+"${PUTS[@]}"}; do [ -r "$p" ] || die "can't read $p"; done
  for p in ${PULLS[@]+"${PULLS[@]}"}; do [[ "$p" =~ ^[A-Za-z0-9._/+-]+$ ]] || bad "--pull takes a plain path: $p"; done
  if [[ "$RESULTS/" == "$PROJECT"/* ]]; then
    git -C "$PROJECT" check-ignore -q -- "$RESULTS/visit.log" 2>/dev/null || die "--results is inside the project and not ignored by git, so it would be tested too: $RESULTS"
  fi
  [ ! -e "$RESULTS" ] || { [ -d "$RESULTS" ] && [ -z "$(ls -A -- "$RESULTS")" ]; } || die "--results must be a new or empty folder: $RESULTS"

  lab_config; WIN_GUEST="lab-$CFG_LAB_PROJECT-$ROLE"
  for i in "${!PULLS[@]}"; do [[ "${PULLS[$i]}" == /* ]] || PULLS[$i]="$GUEST_SRC/${PULLS[$i]}"; done
  V list --all --name >/dev/null 2>&1 || die "virsh gives no answer on $WIN_URI"
  exists || die "$WIN_GUEST does not exist: icesuite lab up $ROLE makes it"
  VISIT_HIDE="$(printf '%s\t%s\n' "$RESULTS" '[results]' "$PROJECT" '[project]' "$PKG" '[icesuite-lab]'; for p in "${STEP_FILES[@]}" ${PUTS[@]+"${PUTS[@]}"}; do printf '%s\t%s\n' "$(dirname "$p")" '[files]'; done)"
  export VISIT_HIDE
  lab_load
  mkdir -p -- "$RESULTS/results"; VISIT_LOG="$RESULTS/visit.log"; : > "$VISIT_LOG"; : > "$RESULTS/times.txt"

  trap 'visit_signal INT 130' INT; trap 'visit_signal TERM 143' TERM; trap 'visit_signal HUP 129' HUP
  end=$((SECONDS + wait * 60)); mark_time "visit by $as to $WIN_GUEST"
  while :; do   # until the guest runs for this visit
    visit_turn '' "$end"
    echo "a visit by $as (process $$, since $(date '+%F %T'))" > "$VISIT_DIR/who"
    visit_arm
    visit_say "start (by $as; $VISIT_OTHERS other IceSuite guests, $VISIT_FREE_MB MB available)"
    mark_time "guest start"; visit_step start 180 finish visit_start
    if (( VISIT_RC )); then
      if [ "$(cat "$VISIT_DIR/run")" != no ] || [ "$(state)" != running ]; then visit_fail start "$VISIT_RC"; break; fi
      visit_say "somebody else started the guest at the same moment: waiting again"
    else
      [ -n "$VISIT_SIGNAL" ] || visit_nap 10
      visit_crowded || { ready=1; break; }
      visit_say "$VISIT_WHY: giving way"
      visit_shutdown; tries=$((tries + 1))
      visit_ok || break
      (( tries < 3 )) || { visit_fail "room (gave way three times)" 75; break; }
    fi
    visit_disarm; visit_close; visit_nap $((60 + RANDOM % 60))   # not in step with another visit that gave way as well
  done

  if [ -n "$ready" ] && visit_ok; then
    timed boot 300 wait_ssh
    [ "${CFG_LAB_AUTO_VIEW:-1}" != 1 ] || lab view "$ROLE" >/dev/null 2>&1 || true   # the owner can watch
    if visit_ok; then
      timed prepare 300 prepare
      ! visit_ok || timed copy 1800 copy_in
      [ -z "$PACKAGES" ] || ! visit_ok || timed packages 1800 install_packages
      for i in "${!STEP_NAMES[@]}"; do
        visit_ok || break
        VISIT_STEP_LOG="$RESULTS/step-${STEP_NAMES[$i]}.log"
        timed "${STEP_NAMES[$i]}" $((SECS + 120)) run_step "$i"
        VISIT_STEP_LOG=''; ! visit_ok || check_disk
      done
      # Whatever failed above, the results come home; only a signal goes straight to the shutdown.
      [ -n "$VISIT_SIGNAL" ] || timed fetch 1800 fetch
    fi
  fi
  visit_shutdown; visit_disarm
  rm -f "$VISIT_DIR/who"; visit_close
  if [ -n "$VISIT_FAILED" ]; then visit_say "FAILED at $VISIT_FAILED, exit $VISIT_CODE; log and results in $RESULTS"
  else visit_say "passed; log and results in $RESULTS"; fi
  mark_time "visit end, exit $VISIT_CODE"
  exit "$VISIT_CODE"
}
main "$@"; exit
