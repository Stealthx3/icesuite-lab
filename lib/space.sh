#!/usr/bin/env bash
# space.sh — the lab pool's free-space floor (sourced). Refuses to start work that would leave the pool's
# drive under LAB_FREE_FLOOR_GB (default 40) once the new guest has grown by its expected size.
# space_check POOL URI EXPECTED_GB WHAT
space_check() {
  local pool="$1" uri="$2" need="$3" what="$4" path free floor="${LAB_FREE_FLOOR_GB:-40}"
  path="$(virsh -q -c "$uri" pool-dumpxml "$pool" | sed -n 's:.*<path>\(.*\)</path>.*:\1:p')"
  [ -n "$path" ] || { echo "space: pool $pool not found" >&2; return 1; }
  free="$(df -B1G --output=avail "$path" | tail -1 | tr -d ' ')"
  if (( free - need < floor )); then
    echo "space: refusing $what: the $pool pool's drive has ${free} GB free, $what needs about ${need} GB, and the floor is ${floor} GB (LAB_FREE_FLOOR_GB). Free space first, or tell the coordinating session." >&2
    return 1
  fi
  echo "space: ${free} GB free in $pool; $what needs about ${need} GB, leaving $((free - need)) GB (floor ${floor})"
}
