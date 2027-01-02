# shellcheck shell=bash
# visit.sh — `win visit`: one unattended visit to the Windows guest. Sourced by win11-dev.sh, whose functions it uses.
# Wait for a turn, start the guest, copy files in, run a setup script over SSH and a test script on the signed-in
# desktop, fetch the results, clean up, shut the guest down.
#
# The lock is flock on $VISIT_DIR/lock. A visit holds it alone from the look at the guest that finds a turn until the
# guest is off (or handed on); `up`, `down` and `destroy` share it, so they refuse during a visit. The kernel drops it
# with the last process that holds it: the visit and its closer, nothing else.
# The closer is a second process, there before the guest starts. If the visit is killed, the closer shuts down the
# guest that visit started; only something that kills both (a stopped systemd unit, a killed cgroup) leaves it on.
VISIT_DIR="$STATE/visit"
VISIT_PY="$(cat "$ROOT/windows/visit.py")"   # read now: an edit during a visit must not reach it
VISIT_FD='' VISIT_SIGNAL='' VISIT_CLOSER='' VISIT_FAILED='' VISIT_CODE=0 VISIT_LOG=/dev/null
VISIT_DOWN_SECS=$(( ${WIN_UPDATE_WAIT_MIN:-30} * 120 + 900 ))   # the longest cmd_down takes: a wait for an update, then a shutdown that finishes one
VISIT_DOWN='win down'   # what a message tells people to run; visit/lab-visit.sh, which sources this file too, has its own

visit_usage() {
  cat >&2 <<'U'
usage: visit --as NAME --results DIR [--setup FILE.ps1] [--test FILE.ps1] [--put PATH]... [--timeout SECONDS]
             [--wait MINUTES] [--keep NEXT] [--token TOKEN]
  --as NAME          who visits (your session's or project's name); others see it while they wait
  --results DIR      a new or empty folder here: gets visit.log, and results/ with what the scripts wrote there
  --setup FILE.ps1   runs over SSH (no desktop); if it fails, the test does not run
  --test FILE.ps1    runs in the signed-in desktop session
  --put PATH         a file or folder to copy in beside the scripts; may be repeated
  --timeout SECONDS  the longest each script may take (1800)
  --wait MINUTES     the longest to wait for a turn (120)
  --keep NEXT        leave the guest running for NEXT, who then has to shut it down; prints a token and writes it to
                     the results folder's file token
  --token TOKEN      take over the guest kept with this token (NEXT is the one to do that), and shut it down at the end
U
  exit 2
}

visit_say() { echo "visit: $*"; echo "visit: $*" >> "$VISIT_LOG"; }
visit_boot() { cat /proc/sys/kernel/random/boot_id; }
visit_run_id() { # names the guest's current start, "- …" while it is off; fails if virsh gives no answer for 10 tries
  local id
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    id="$(V domid "$WIN_GUEST" 2>/dev/null | head -1)" || id=''
    [[ "$id" =~ ^([0-9]+|-)$ ]] && { echo "$id $(visit_boot)"; return 0; }
    sleep 1
  done
  return 1
}
visit_open() { mkdir -p "$VISIT_DIR"; chmod 700 "$STATE"; exec {VISIT_FD}>>"$VISIT_DIR/lock"; }
visit_close() { exec {VISIT_FD}>&-; }
visit_who() { cat "$VISIT_DIR/who" 2>/dev/null || echo "another command"; }
visit_kept() { # the lines of a handover that belongs to the guest's current run: FOR, BY, SINCE, RUN, TOKEN
  local k; k="$(cat "$VISIT_DIR/kept" 2>/dev/null)" || return 1
  [ "$(sed -n 4p <<< "$k")" = "$(visit_run_id)" ] && echo "$k"
}
visit_kept_text() { local k; k="$(visit_kept)" || return 1; echo "kept running for $(sed -n 1p <<< "$k") by $(sed -n 2p <<< "$k") since $(sed -n 3p <<< "$k")"; }

# down and destroy: a kept guest goes off only by the token, so nobody ends another session's turn by accident.
visit_may_end() { # visit_may_end [--token TOKEN]
  [ $# -eq 0 ] || { [ $# -eq 2 ] && [ "$1" = --token ]; } || { echo "usage: down|destroy [--token TOKEN]" >&2; exit 2; }
  ! visit_kept >/dev/null || [ "$(visit_kept | sed -n 5p)" = "${2:-}" ] ||
    die "refused: the guest is $(visit_kept_text), and this is not its token (win status shows how to end it if that session is gone)"
}

# up, down and destroy: refuse while a visit has the guest, and keep a visit from beginning until they are done.
visit_free() {
  visit_open
  flock -s -w 2 "$VISIT_FD" || die "refused: the guest belongs to $(visit_who)"
}
visit_status() {
  [ -e "$VISIT_DIR/lock" ] || return 0
  if ! flock -n -s "$VISIT_DIR/lock" true; then echo "in use: $(visit_who)"
  elif [ "$(state)" = running ] && visit_kept >/dev/null; then echo "$(visit_kept_text), who has to shut it down: win down --token $(visit_kept | sed -n 5p)"; fi
}

visit_nap() { # a sleep a signal ends at once
  local p; sleep "$1" & p=$!
  wait "$p" 2>/dev/null || kill "$p" 2>/dev/null || true
}

# visit_step NAME SECONDS stop|finish COMMAND...: run one step in a process group of its own, without the lock, its
# output through visit.py. Sets VISIT_RC and keeps the first failure. stop: a signal ends the step; finish: it doesn't.
visit_step() {
  local name="$1" limit="$2" onsignal="$3" pid end; shift 3
  [ "$name" = start ] || visit_say "$name"
  set -m
  ( exec {VISIT_FD}>&-; trap - INT TERM HUP; "$@" 2>&1 | python3 -c "$VISIT_PY" stream "$STATE/password" "${VISIT_STEP_LOG:-$VISIT_LOG}" ) </dev/null &
  pid=$!; set +m
  end=$((SECONDS + limit)); VISIT_RC=0
  while kill -0 "$pid" 2>/dev/null; do
    if (( SECONDS >= end )); then visit_say "$name: stopped after $limit s"; VISIT_RC=124; kill -KILL -- "-$pid" 2>/dev/null || true; break; fi
    if [ -n "$VISIT_SIGNAL" ] && [ "$onsignal" = stop ]; then kill -KILL -- "-$pid" 2>/dev/null || true; break; fi
    sleep 0.3 || true
  done
  if (( VISIT_RC )); then wait "$pid" 2>/dev/null || true
  else wait "$pid" 2>/dev/null || VISIT_RC=$?; fi
  [ "$name" = start ] || (( VISIT_RC == 0 )) || [ -n "$VISIT_SIGNAL" ] || visit_fail "$name" "$VISIT_RC"
}
visit_fail() { # visit_fail STEP CODE: only the first failure decides the exit code
  visit_say "step $1 failed, exit $2"
  [ -n "$VISIT_FAILED" ] || { VISIT_FAILED="$1"; VISIT_CODE="$2"; }
}
visit_signal() { # a signal ends the visit: remembered here, acted on between steps
  [ -n "$VISIT_SIGNAL" ] || { VISIT_SIGNAL="$1"; [ -n "$VISIT_FAILED" ] || { VISIT_FAILED="a signal ($1)"; VISIT_CODE="$2"; }; }
}
visit_ok() { [ -z "$VISIT_FAILED" ] && [ -z "$VISIT_SIGNAL" ]; }

# The marker of what this visit started: no, "starting PID" or "ours RUN". Replaced whole, because the closer may read
# it at any moment: read half written, it made the closer leave the guest on.
visit_mark() { echo "$1" > "$VISIT_DIR/run.new"; mv "$VISIT_DIR/run.new" "$VISIT_DIR/run"; }

# Whose the guest's current start is. VISIT_GUEST: ours (this visit started it or took it over), other, off, or
# unknown (virsh gives no answer, or the start was cut off). Only "ours" is this visit's to shut down.
visit_verdict() {
  local run id; run="$(cat "$VISIT_DIR/run" 2>/dev/null)" || run=no
  VISIT_GUEST=unknown; id="$(visit_run_id)" || return 0
  case "$id:$run" in
    -*) VISIT_GUEST=off ;;
    "$id:ours $id") VISIT_GUEST=ours ;;
    *:"ours unknown"|*:starting*|*:) ;;   # an empty marker says nothing
    *) VISIT_GUEST=other ;;
  esac
}
visit_start() { # its own step, so it also finishes when the visit is killed meanwhile
  local id
  visit_mark "starting $BASHPID"
  if V start "$WIN_GUEST" >/dev/null; then id="$(visit_run_id)" || id=unknown; visit_mark "ours $id"
  else visit_mark no; return 1; fi
}
visit_closer() { # visit_closer PARENT
  local ppid run pid rc
  trap '' INT TERM HUP
  while read -r _ _ _ ppid _ < /proc/self/stat && [ "$ppid" = "$1" ]; do sleep 1; done
  sleep 1   # a start that began in the visit's last moment has written its line by now
  while run="$(cat "$VISIT_DIR/run")" && [[ "$run" == starting* ]]; do   # as long as the start itself runs
    pid="${run#starting }"; kill -0 "$pid" 2>/dev/null || break; sleep 1
  done
  [ "$(cat "$VISIT_DIR/run")" != no ] || return 0
  if [ -e "$VISIT_DIR/kept" ]; then echo "visit: ended early, after the guest was handed on"; return 0; fi
  for _ in 1 2 3 4 5 6; do visit_verdict; [ "$VISIT_GUEST" = unknown ] || break; done
  if [ "$VISIT_GUEST" = ours ]; then
    echo "visit: ended early; shutting down the guest it started"
    echo "$(visit_who), which ended early; the guest is being shut down" > "$VISIT_DIR/who.new"; mv "$VISIT_DIR/who.new" "$VISIT_DIR/who"
    for _ in 1 2 3; do rc=0; (cmd_down) || rc=$?; visit_verdict; [ "$VISIT_GUEST" = ours ] && (( rc != 76 )) || break; done
  fi
  [ "$VISIT_GUEST" = off ] || echo "visit: ended early; the guest is on or its state is unknown ($VISIT_GUEST): run $VISIT_DOWN"
}
visit_arm() {
  visit_mark no
  set -m
  visit_closer "$$" </dev/null >>"$VISIT_LOG" 2>&1 &
  VISIT_CLOSER=$!; set +m
}
visit_disarm() {
  [ -n "$VISIT_CLOSER" ] || return 0
  kill -KILL -- "-$VISIT_CLOSER" 2>/dev/null || true; wait "$VISIT_CLOSER" 2>/dev/null || true; VISIT_CLOSER=''
}
visit_shutdown() { # the guest is off at the end, or the visit fails and says so
  [ "$(cat "$VISIT_DIR/run")" != no ] || return 0   # this visit started nothing
  visit_verdict
  for _ in 1 2 3; do
    [ "$VISIT_GUEST" = ours ] || break
    visit_step shutdown "$VISIT_DOWN_SECS" finish cmd_down; visit_verdict
    (( VISIT_RC != 76 )) || break   # busy with an update: asking again at once doesn't help
  done
  case "$VISIT_GUEST" in
    off) visit_mark no; return 0 ;;
    ours) visit_say "THE GUEST IS STILL RUNNING: run $VISIT_DOWN" ;;
    other) visit_say "the running guest is no longer the one this visit started: left alone. Whoever started it has to run $VISIT_DOWN" ;;
    *) visit_say "can't tell whether the guest this visit started is still running: run $VISIT_DOWN" ;;
  esac
  visit_fail shutdown 1
}

visit_disk() { # every disk of the guest in the lab's pool
  V dumpxml --inactive "$WIN_GUEST" | python3 -c '
import os, sys, xml.etree.ElementTree as ET
pool, folder = sys.argv[1], os.path.realpath(sys.argv[2])
for d in ET.parse(sys.stdin).iterfind("devices/disk"):
    s = d.find("source")
    if d.get("device", "disk") != "disk" or s is None: continue
    f = s.get("file")
    if s.get("pool") != pool and not (f and os.path.realpath(f).startswith(folder + os.sep)):
        sys.exit("refused: a disk of the guest is outside the pool " + pool)' \
    "$WIN_POOL" "$(V pool-dumpxml "$WIN_POOL" | sed -n 's|.*<path>\(.*\)</path>.*|\1|p' | head -1)"
}

# One look at the guest, under the lock. VISIT_TURN: start, take (kept, and this is its token), gone (a token,
# but no guest kept with it) or empty, with VISIT_WHY.
visit_look() { # visit_look TOKEN
  local s; VISIT_TURN='' VISIT_WHY=''; s="$(state)"
  case "$s" in
    running)
      if visit_kept >/dev/null; then
        if [ "$(visit_kept | sed -n 5p)" = "$1" ]; then VISIT_TURN=take; else VISIT_WHY="the guest is $(visit_kept_text)"; fi
      elif visit_verdict; [ "$VISIT_GUEST" = ours ]; then VISIT_WHY="the guest still runs after $(visit_who), which did not shut it down: that takes a win down"
      else VISIT_WHY="the guest is running, started outside a visit"; fi ;;
    "shut off")
      rm -f "$VISIT_DIR/kept"
      VISIT_OTHERS="$(suite_active 2>/dev/null)" || VISIT_OTHERS=0   # then check_cap refuses
      VISIT_FREE_MB="$(awk '/^MemAvailable/ {print int($2/1024)}' "${LAB_MEMINFO:-/proc/meminfo}")"
      if VISIT_WHY="$(check_cap 2>&1)"; then VISIT_TURN=start; else VISIT_WHY="${VISIT_WHY#win11-dev: }"; fi ;;
    *) VISIT_WHY="the guest's state is '${s:-unknown}'" ;;
  esac
  [ -z "$1" ] || [ "$VISIT_TURN" = take ] || case "$s" in running|"shut off") VISIT_TURN=gone ;; esac
}
visit_turn() { # visit_turn TOKEN END: returns with the lock held and VISIT_TURN set, or ends the script
  local said='' plain
  while :; do
    visit_open
    if flock -n "$VISIT_FD"; then visit_look "$1"; else VISIT_TURN='' VISIT_WHY="$(visit_who) has the guest"; fi
    [ -z "$VISIT_SIGNAL" ] || { visit_say "ended by $VISIT_SIGNAL while waiting; nothing was started"; exit "$VISIT_CODE"; }
    [ -z "$VISIT_TURN" ] || return 0
    visit_close   # so that whoever has the guest can shut it down or take it over
    plain="${VISIT_WHY//[0-9]/}"; [ "$plain" = "$said" ] || { visit_say "waiting: $VISIT_WHY"; said="$plain"; }
    (( SECONDS < $2 )) || { visit_say "no turn in time: $VISIT_WHY; nothing was started, exit 75"; exit 75; }
    visit_nap 30
  done
}
visit_crowded() { # other guests that started while ours did: more than the lab allows, so ours gives way; why in VISIT_WHY
  local n='' max
  for _ in 1 2 3 4 5; do n="$(suite_active 2>&1)" && break; VISIT_WHY="$n, so the running guests can't be counted"; n=''; sleep 1; done
  [ -n "$n" ] || return 0
  VISIT_WHY="other guests started meanwhile, more than the lab allows"; max="$(lab_setting LAB_MAX_GUESTS maxGuests 3)"
  (( n >= max || (n >= 3 && n > VISIT_OTHERS && VISIT_FREE_MB < 32768) ))
}

visit_script() { # the command that runs FILE.ps1 in the visit's folder; Windows' exit codes outside 0-255 become 1
  echo "Set-Location '$1'; powershell -NoProfile -ExecutionPolicy Bypass -File '.\\$2'; \$c = \$LASTEXITCODE; $VISIT_CODES"
}
VISIT_CODES='if ($c -lt 0 -or $c -gt 255) { Write-Output "exit code $c, passed on as 1"; $c = 1 }; exit $c'
# The same over SSH, where the time limit has to be kept in the guest: a closed connection does not end the script,
# which would go on working and hold the visit's folder. The script ends with everything it started.
visit_script_ssh() { # visit_script_ssh FOLDER FILE SECONDS
  echo "\$p = Start-Process powershell -WorkingDirectory '$1' -NoNewWindow -PassThru -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '.\\$2'; \$null = \$p.Handle; if (-not \$p.WaitForExit($3 * 1000)) { taskkill /T /F /PID \$p.Id | Out-Null; \$null = \$p.WaitForExit(10000); Write-Output 'stopped after $3 s'; exit 124 }; \$p.WaitForExit(); \$c = \$p.ExitCode; $VISIT_CODES"
}
visit_fetch() { # visit_fetch GUEST_FOLDER RESULTS
  local rc=0
  cmd_get "$1/results" "$2" || rc=$?
  python3 -c "$VISIT_PY" tree "$STATE/password" "$2" || rc=1
  return "$rc"
}

cmd_visit() {
  local token='' as='' results='' setup='' test='' keep='' secs=1800 wait=120 puts=() p b seen=' results ' end tries=0 dir ready=''
  while [ $# -gt 0 ]; do
    [ $# -ge 2 ] || visit_usage
    case "$1" in
      --as) as="$2" ;; --results) results="$2" ;; --setup) setup="$(realpath -sm -- "$2")" ;; --test) test="$(realpath -sm -- "$2")" ;; --keep) keep="$2" ;;
      --token) token="$2"; [[ "$token" =~ ^[0-9a-f]{12}$ ]] || die "not a token: $token" ;;
      --timeout) secs="$2" ;; --wait) wait="$2" ;; --put) puts+=("$(realpath -sm -- "$2")") ;;
      *) visit_usage ;;
    esac
    shift 2
  done
  [ -n "$as" ] && [ -n "$results" ] && [ -n "$setup$test" ] || visit_usage
  [[ "$secs" =~ ^[1-9][0-9]{0,4}$ && "$wait" =~ ^(0|[1-9][0-9]{0,3})$ ]] || visit_usage
  for p in "$as" ${keep:+"$keep"}; do [[ "$p" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$ ]] || die "a name is letters, digits, dot, dash and underscore: $p"; done
  for p in ${setup:+"$setup"} ${test:+"$test"}; do
    [[ "$(basename "$p")" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.ps1$ ]] && [ -f "$p" ] || die "not a .ps1 file with a plain name: $p"
  done
  for p in ${setup:+"$setup"} ${test:+"$test"} ${puts[@]+"${puts[@]}"}; do
    [ -r "$p" ] || die "can't read $p"
    b="$(basename "$p")"; [[ "$seen" != *" ${b,,} "* ]] || die "two things named $b would land in the same guest folder"
    seen+="${b,,} "
  done
  results="$(realpath -m -- "$results")"
  exists || die "$WIN_GUEST does not exist: run build"
  [ ! -e "$results" ] || { [ -d "$results" ] && [ -z "$(ls -A -- "$results" | sed "/^visit\.log$/d")" ]; } || die "--results must be a new or empty folder: $results"
  mkdir -p -- "$results"; VISIT_LOG="$results/visit.log"; : > "$VISIT_LOG"
  dir="C:/Users/$WIN_USER/visit"

  trap 'visit_signal INT 130' INT; trap 'visit_signal TERM 143' TERM; trap 'visit_signal HUP 129' HUP
  end=$((SECONDS + wait * 60))
  while :; do   # until the guest runs for this visit
    visit_turn "$token" "$end"
    [ "$VISIT_TURN" != gone ] || { visit_say "no guest is kept with this token any more; nothing was started, exit 1"; exit 1; }
    echo "a visit by $as (process $$, since $(date '+%F %T'))" > "$VISIT_DIR/who"
    visit_arm
    if [ "$VISIT_TURN" = take ]; then
      visit_say "taking over the guest $(visit_kept_text); this visit now shuts it down${keep:+, or hands it on to $keep}"
      visit_mark "ours $(sed -n 4p "$VISIT_DIR/kept")"; rm -f "$VISIT_DIR/kept"; token=''; ready=1; break
    fi
    visit_step disk 60 finish visit_disk
    (( VISIT_RC == 0 )) || break
    visit_say "start (by $as; $VISIT_OTHERS other IceSuite guests, $VISIT_FREE_MB MB available)"
    visit_step start 180 finish visit_start
    if (( VISIT_RC )); then
      # cut off after its 180 s, or refused for another reason than a guest that runs already
      if [ "$(cat "$VISIT_DIR/run")" != no ] || [ "$(state)" != running ]; then
        visit_fail start "$VISIT_RC"; visit_say "virsh did not start the guest; if win status shows it running later, run win down"; break
      fi
      visit_say "somebody else started the guest at the same moment: waiting again"
    else
      [ -n "$VISIT_SIGNAL" ] || visit_nap 10
      visit_crowded || { ready=1; break; }
      visit_say "$VISIT_WHY: giving way"
      visit_shutdown; tries=$((tries + 1))
      visit_ok || break
      (( tries < 3 )) || { visit_fail "room (gave way three times)" 75; break; }
    fi
    visit_disarm; visit_close; visit_nap 60
  done

  if [ -n "$ready" ] && visit_ok; then
    visit_step boot 660 stop wait_for 600 "SSH on the guest" probe 'exit 0'
    if visit_ok; then
      visit_step prepare 120 stop gssh "\$ErrorActionPreference = 'Stop'; if (Test-Path '$dir') { Remove-Item -Recurse -Force '$dir' }; New-Item -ItemType Directory -Force '$dir/results' | Out-Null"
      ! visit_ok || visit_step copy 1800 stop cmd_put ${setup:+"$setup"} ${test:+"$test"} ${puts[@]+"${puts[@]}"} "$dir"
      [ -z "$setup" ] || ! visit_ok || visit_step setup $((secs + 120)) stop gssh "$(visit_script_ssh "$dir" "$(basename "$setup")" "$secs")"
      if [ -n "$test" ] && visit_ok; then
        visit_step sign-in 200 stop wait_for 180 "a signed-in desktop (win autologon on)" probe 'if ((Get-CimInstance Win32_ComputerSystem).UserName) { exit 0 } else { exit 1 }'
        ! visit_ok || visit_step test $((secs + 120)) stop cmd_desktop --timeout "$secs" "$(visit_script "$dir" "$(basename "$test")")"
      fi
      # Whatever failed above, the results come home; only a signal goes straight to the shutdown.
      [ -n "$VISIT_SIGNAL" ] || visit_step fetch 1800 stop visit_fetch "$dir" "$results"
      [ -n "$VISIT_SIGNAL" ] || visit_step cleanup 120 stop gssh "foreach (\$i in 1..5) { Remove-Item -Recurse -Force '$dir' -ErrorAction SilentlyContinue; if (-not (Test-Path '$dir')) { exit 0 }; Start-Sleep 2 }; Write-Output 'could not remove $dir'; exit 1"
    else keep=''; fi
  else keep=''; fi

  VISIT_GUEST=''; [ -z "$keep" ] || [ -n "$VISIT_SIGNAL" ] || visit_verdict
  if [ "$VISIT_GUEST" = ours ]; then
    token="$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')"; echo "$token" > "$results/token"
    printf '%s\n' "$keep" "$as" "$(date '+%F %T')" "$(sed 's/^ours //' "$VISIT_DIR/run")" "$token" > "$VISIT_DIR/kept.new"; mv "$VISIT_DIR/kept.new" "$VISIT_DIR/kept"
    visit_disarm
    visit_say "THE GUEST IS STILL RUNNING, kept for $keep. $keep has to shut it down: 'win down --token $token', or 'win visit --as $keep --token $token', which takes it over and shuts it down at its end"
  else
    [ "$VISIT_GUEST" != off ] || visit_fail "keep (the guest went off during the visit)" 1
    visit_shutdown; visit_disarm
  fi
  rm -f "$VISIT_DIR/who"; visit_close
  if [ -n "$VISIT_FAILED" ]; then visit_say "FAILED at $VISIT_FAILED, exit $VISIT_CODE; log and results in $results"
  else visit_say "passed; log and results in $results"; fi
  exit "$VISIT_CODE"
}
