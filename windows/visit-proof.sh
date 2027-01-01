#!/usr/bin/env bash
# visit-proof.sh — is `win visit` right on the real Windows guest? Nine short visits that end in each way on purpose,
# and a check that the signed-in desktop was really there. The guest starts once: each visit keeps it for the next,
# and the last one shuts it down. If all nine are right, a tenth visit starts the guest again and is killed in its
# setup: the guest has to go off by itself. Harmless: the scripts (windows/visit-proof/) write only in the visit's own folder.
# Usage: windows/visit-proof.sh OUT_DIR   a new or empty folder for the logs and results
# Needs `win autologon on`. Exit 0 if everything was as expected.
set -euo pipefail
[ $# -eq 1 ] || { sed -n '2,7p' "$0" >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"; OUT="$(realpath -m -- "$1")"; NAME=visit-proof
mkdir -p -- "$OUT"; [ -z "$(ls -A -- "$OUT")" ] || { echo "visit-proof: $OUT is not empty" >&2; exit 2; }
win() { bash "$HERE/win11-dev.sh" "$@"; }
token='' dir=''
finish() { # stopped between two visits: the guest kept with our token goes off; any other is left alone
  [ ! -s "$dir/out/token" ] || token="$(cat "$dir/out/token")"
  [ -z "$token" ] || ! win status 2>/dev/null | grep -q -- "--token $token" || win down --token "$token"
}
trap finish EXIT; trap 'exit 143' TERM; trap 'exit 130' INT; trap 'exit 129' HUP

#      case          exit  failed step  ("-": none)
CASES='test 0        0     -
setup 7       7     setup
setup throw   1     setup
setup 256     1     setup
setup hang    124   setup
test 7        7     test
test throw    1     test
test hang     124   test
both 0        0     -'
bad=0 n=0 total="$(wc -l <<< "$CASES")"
wrong() { echo "visit-proof: WRONG: $*"; bad=$((bad + 1)); }
while read -r part how want step <&3; do
  n=$((n + 1)); dir="$OUT/$n-$part-$how"; mkdir "$dir"
  # "both 0": no part is told to end early, so check.ps1 does its whole desktop check
  echo "$part $how" > "$dir/case.txt"
  args=(--as "$NAME" --results "$dir/out" --setup "$HERE/visit-proof/setup.ps1" --test "$HERE/visit-proof/check.ps1" --put "$dir/case.txt" --timeout 120 --wait 5)
  [ "$how" != hang ] || args+=(--timeout 20)
  (( n == total )) || args+=(--keep "$NAME")
  [ -z "$token" ] || args+=(--token "$token")
  echo "visit-proof: $n of $total: $part ends with $how"
  rc=0; win visit "${args[@]}" || rc=$?
  log="$dir/out/visit.log"; token="$(cat "$dir/out/token" 2>/dev/null || true)"
  [ "$rc" != 75 ] || { wrong "no turn"; break; }
  (( n == total )) || [ -n "$token" ] || { wrong "case $part $how: the guest was not kept (exit $rc)"; break; }
  [ "$rc" = "$want" ] || wrong "case $part $how: exit $rc, expected $want"
  failed="$(sed -n 's/^visit: step \(.*\) failed, exit .*/\1/p' "$log" | paste -sd, -)"
  [ "${failed:--}" = "$step" ] || wrong "case $part $how: failed steps '${failed:--}', expected '$step'"
  [ "$(tr -d '\r' < "$dir/out/results/setup.txt" 2>/dev/null)" = "session 0" ] || wrong "case $part $how: setup.txt did not come home from session 0"
  if [ "$step" = setup ]; then [ ! -e "$dir/out/results/test.txt" ] || wrong "case $part $how: the test ran after a failed setup"
  else [ -s "$dir/out/results/test.txt" ] || wrong "case $part $how: test.txt did not come home"; fi
  if [ "$how" = hang ]; then grep -q 'stopped after 20 s' "$log" || wrong "case $part $how: the log does not say it was stopped"; fi
  if [ "$part" = both ]; then
    [ "$(grep -c '^ok ' "$dir/out/results/test.txt" 2>/dev/null)" = 5 ] || wrong "the signed-in desktop was not fully there: $dir/out/results/test.txt"
  fi
done 3<<< "$CASES"
state="$(win status)"; [[ "$state" == *": shut off"* ]] || wrong "the guest is not off at the end: $state"
if (( bad == 0 )); then
  dir="$OUT/killed"; mkdir "$dir"; echo "setup hang" > "$dir/case.txt"
  echo "visit-proof: one more visit, killed in its setup"
  bash "$HERE/win11-dev.sh" visit --as "$NAME" --results "$dir/out" --setup "$HERE/visit-proof/setup.ps1" --put "$dir/case.txt" --wait 5 & pid=$!
  while kill -0 "$pid" 2>/dev/null && ! grep -qx 'visit: setup' "$dir/out/visit.log" 2>/dev/null; do sleep 1; done
  sleep 5
  if kill -KILL "$pid" 2>/dev/null; then
    wait "$pid" 2>/dev/null || true; end=$((SECONDS + 600)); state="$(win status)"
    while [[ "$state" != *": shut off"* || "$state" == *"in use:"* ]] && (( SECONDS < end )); do sleep 5; state="$(win status)"; done
    [[ "$state" == *": shut off"* ]] || { wrong "the killed visit left the guest on: $state"; win down || wrong "win down failed too: shut the guest down by hand"; }
  else wrong "the visit to be killed had ended already"; fi
fi
if (( bad )); then echo "visit-proof: FAILED, $bad wrong; logs in $OUT"; exit 1; fi
echo "visit-proof: passed, $total of $total and the killed one; logs in $OUT"
