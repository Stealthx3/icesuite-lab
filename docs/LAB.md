# Lab — icesuite-lab

icesuite-lab builds and tests in libvirt lab guests (VM Lab Standard v1.4) through devkit's `icesuite lab`,
watchable in Virtual Machine Manager. It also *makes* guests for other projects: base images, the shared
server guest and the Windows development guest. CI runs the unit tests on GitHub's runners.

## Host (from lab.sh doctor)

Recorded per machine in `~/.config/vm-lab/machine.env` and `~/.config/icesuite/machine.json`, never here.

## Guest decision (§2)

VM for everything: image builds need a full Debian guest to flatten into a volume; the server guest runs
rootless podman; the Windows guest is a full VM by nature.

## Guests (watch in virt-manager → QEMU/KVM)

| Guest | Config | Role | Use |
| --- | --- | --- | --- |
| `lab-icesuite-lab-main` | `lab.env` | main | Node tests, shellcheck, PII scan. Also holds jq (1 Jan 2027, left by the first real `labkit visit`) |
| `lab-icesuite-lab-server` | `lab.server.env` | server | The shared test servers for every project on this host (`icesuite labkit server`) |
| `lab-icesuite-lab-img-<kind>` | `lab.image.env` | img-<kind> | Short-lived: builds one base image, then is destroyed (`images/build.sh`) |
| `lab-icesuite-lab-verify-<kind>` | `.lab/verify-<kind>.env` | verify-<kind> | Short-lived: boots a built image and runs its smoke check (`images/verify.sh`) |
| `lab-icesuite-lab-av` | — (`hw av`) | — | The layer-3 guest: a plain QEMU process on the IceSuite QEMU with the HDMI sink, from the `hw` image; ssh on 127.0.0.1:22222; state in `~/.local/state/icesuite-lab/av/` (QEMU's stderr in `qemu.log`, earlier captures in `capture/before-<time>/`). Counts toward the cap |
| `lab-icesuite-lab-win11dev` | `windows/win11-dev.env` | — | The Windows 11 development guest (WS1), `windows/win11-dev.sh` |

At most 3 IceSuite guests run at once on the host, across every session, counting both `qemu:///system` and
`qemu:///session`. Shut every guest down at the end of each work unit; the Windows guest is large (12 GB of memory),
so never leave it running.

**Which guests count.** labkit (`guests`, `hosts`, `place`, `hw av up`) and `win11-dev.sh` count IceSuite's own
names only, so a new project's guests never count by accident (`lib/guests.mjs`, checked against both URIs 25 Dec):

| Counts (IceSuite) | Whose |
| --- | --- |
| `lab-ice*` | IceFin, IceBreaker, IceTube, IceArchive, IceCaps, IceReport, IceTheme, every `icesuite-*` repository |
| `lab-audiocaps-*`, `lab-displaycaps-*`, `lab-inputcaps-*` | the foundational libraries |
| `lab-jfsso-*` | the Jellyfin SSO server |
| `themeable-*` | IceRom (romm-themeable): `themeable-lab` |
| `argosy-lab-*` | Argosy's test desktops, on `qemu:///session` (owner, 17 Dec) |

`win up`, `win visit`, `labkit visit` and `hw av up` share one count and one limit, `lib/cap.sh`: `maxGuests` in machine.json
(3 without it), and 32 GB available for a guest beyond the third. They ask `qemu:///system` and `qemu:///session` and
look at the running QEMU processes, which also shows the av guest (a plain QEMU). If one of the two gives no answer,
nothing starts. A libvirt that isn't there at all is no reason to refuse.

Never counted, even if a name above matched: `lab-ti-*`, `lab-jobs-*`, `lab-tick-tock-*`, `lab-th-*` (New Dawn),
`lab-altered-*` (Altered Universe), `lab-hookfix-*` (a hooks test). `LAB_SUITE_GUESTS` adds IceSuite names and `LAB_MAX_GUESTS_IGNORE` or
machine.json's `lab.maxGuestsIgnore` adds ignores (space-separated globs).

devkit's `lab up` counts every `lab-*` guest on its own URI less `lab.maxGuestsIgnore`, and doesn't see
`argosy-lab-*` or `themeable-lab`. For it to agree with labkit, machine.json needs one line (sitting-queue row 68):
`"maxGuestsIgnore": ["lab-ti-*", "lab-jobs-*", "lab-tick-tock-*", "lab-th-*", "lab-altered-*", "lab-hookfix-*"]`.

## Provisioning

- Images: `images/<kind>.sh` inside the build guest, sharing `images/common.sh` (Node 24 from the official tarball, checksum checked).
- Server guest: `servers/server.sh provision` (podman, ffmpeg, python3, lingering for the lab user).
- Windows: `windows/firstlogon.ps1` from the answer-file disc, then `windows/provision.ps1` over SSH.

## Commands

**Running them.** The forms below say `icesuite labkit …`. They need devkit on PATH and this plug-in findable:
`export ICESUITE_PLUGIN_PATH=<this checkout>` (devkit looks there, in `node_modules` and in npm's global folder,
never in `machine.json`). Where `icesuite` isn't on PATH, use `node <devkit checkout>/bin/icesuite.mjs` instead. The
form that always works, from this checkout, is `node bin/labkit.mjs <command>` (`node bin/labkit.mjs qemu status`).

**Owner steps** (they need the host's sudo):
- Install the IceSuite QEMU: `node bin/labkit.mjs qemu install`, or directly
  `sudo apt-get install -y --reinstall ~/.local/state/icesuite-lab/qemu/icesuite-qemu_*.deb`. Check it with
  `node bin/labkit.mjs qemu check` (or `bash qemu/check.sh`).
- Remove it: `node bin/labkit.mjs qemu remove`, or directly `sudo apt-get remove -y icesuite-qemu`.
- The Windows guest's install media (owner, 24 Dec: "Use the ISOs I already have available"): the official Windows 11
  25H2 ISO already in the host's libvirt install-media pool `iso` (`WIN_RETAIL_ISO`), installed as Windows 11 Pro
  with Microsoft's generic key: unactivated, no expiry. `WIN_MEDIA=eval` would take Microsoft's 90-day Enterprise
  evaluation from that folder instead (a file name containing `CLIENTENTERPRISEEVAL`), and `win build --iso FILE`
  any ISO there. Sessions never download install media. A rebuild is `win destroy`, `win build`, `win provision`,
  `win check`.

- Tests: `icesuite lab run 'npm test 2>&1 | tail -n 30'`
- Image: `icesuite labkit image build rust`, then `icesuite labkit image smoke rust` (a fresh guest from the newest rust image runs its smoke check)
- Servers: `icesuite labkit server up jellyfin@12`, then `icesuite labkit server url jellyfin@12`. `server map
  [--json]` lists them by name (`jf12`, `jf1011`, `romm55`, `grimmory36`: IceFin Player's names) with host and port.
  `server creds --pipe [NAME…]` writes the setup's generated credentials (`{name: {user, password}}`, IceFin Player's
  `creds.json` shape) into a pipe and refuses a terminal or a file; it reads them over ssh, not `lab exec`, whose `lab-run` would
  copy them to the guest's console log. Pipe it straight into the other guest, so nothing shows or stays on the host.
- Hosts (PLAN 4.1): `icesuite labkit hosts [--json] [--quick]` lists the lab hosts and checks each: libvirt reachable,
  the lab pool (`VMDisks`) running and its free space, free memory, the IceSuite guests active against its cap, the
  IceSuite QEMU (`qemu check`; `--quick` checks only the package and its sink device) and whether it lists a GPU.
  Exit 1 when a host is unreachable or its pool isn't running. The hosts are machine.json's `lab.hosts` (schema
  `schemas/hosts.schema.json`); with none, this machine is the one host, `local`, on `lab.uri` (today's case).
- Placement (PLAN 4.1, the interface devkit's `lab up` hook calls):
  `icesuite labkit place [--project NAME] [--role ROLE] [--ram-mb N] [--disk-gb N] [--needs qemu-icesuite,gpu]`.
  - It reads the host list and the project's lab env (`LAB_ENV`, default `lab.env`, in the project folder): its pin
    `LAB_HOST` (or `LAB_HOST` in the environment), and `LAB_RAM_MB` and `LAB_DISK_GB` unless given. It picks the host
    with the most free memory that meets `--needs`, keeps the host's reserve free (`reserveMb`, default 4096), keeps
    the pool's free-space floor (`LAB_FREE_FLOOR_GB`, default 40) and is under its guest cap.
  - stdout is one line, `LAB_URI=<uri> LAB_HOST=<name>`; the reason for the choice, and any host left out, go to stderr.
  - Exit 0 means placed. Exit 3 means no host fits, with every host's reason on stderr; `lab up` then stops. Exit 2
    means a usage error.
  - With a single host, or a pinned one, only a missing need, an unreachable libvirt or a stopped pool stop it; memory,
    space and the cap are notes on stderr, and `lab up` makes its own checks, so `lab up` behaves as today.
  - devkit's `lab up` calls it (icesuite-devkit#36, from devkit 1.3.0; a project pinned to 1.2.0 sees no change): it
    finds `place` in this plug-in's `lab.subcommands` (package.json), runs it before creating a guest, takes `LAB_URI`
    and `LAB_HOST` from exit 0 and stops on exit 3. devkit also validates machine.json's `lab.hosts` from 1.3.0.
- The shared Jellyfins' media: `make-media.sh`'s SDR and HDR10 clips, and `make-hdr-media.sh`'s HDR10+ and Dolby Vision
  5 and 8.1 clips (IceFin Player's, all generated). `server provision` builds hdr10plus_tool 1.7.2 and dovi_tool 2.3.1
  from their tags; `server up` makes the clips and rescans.
- IceFin Player's lab matrix against the shared server guest (2.6), run by IceFin's session in its own guest:
  1. `icesuite labkit server up jellyfin@12 jellyfin@10.11`, then `server map` (jf12 on :8096, jf1011 on :18096).
  2. The credentials: `icesuite labkit server creds --pipe jf12 jf1011 | (cd <icefin-player checkout> && scripts/lab.sh
     exec 'umask 077; mkdir -p ~/jf-shared; cat > ~/jf-shared/creds.json')`.
  3. IceFin's tests take `servers.json`'s ports (jf1011 :8096, jf12 :8097) on `ICEFIN_SERVER_HOST`, so in its guest,
     with its own Jellyfin containers stopped, forward its loopback ports to the server guest: `socat
     TCP-LISTEN:8096,bind=127.0.0.1,fork,reuseaddr TCP:<server>:18096` and `TCP-LISTEN:8097,… TCP:<server>:8096`.
  4. Run its matrix with `ICEFIN_JF_DIR=$HOME/jf-shared`, then stop the forwards and start its own servers again.
- Windows: `icesuite labkit win build`, `win provision`, `win check`, `win up`, `win down`; files to and from it with `win put LOCAL… GUEST_DIR` and `win get GUEST_PATH… LOCAL_DIR` (scp, recursive, guest paths as `C:/Users/lab/src`, spaces allowed; a put makes the guest folder first, and a folder goes inside it: `win put src C:/x` gives `C:/x/src`). Tested 25 Dec: a file and a tree each way, byte-identical
- Windows, the guest limit: `win up` and `win build` follow machine.json as devkit's `lab.sh` does: fewer than
  `lab.maxGuests` guests active (3 without it), and `lab.hostReserveMb` (4096 without it) still free after the guest's
  own memory. A fourth guest also needs 32 GB available (the owner, 31 Dec); `lab.sh` doesn't check that part yet.
- Windows, automatic sign-in: `icesuite labkit win autologon on|off|status`, for live tests that need a signed-in
  desktop after every start. It works only on this project's Windows guest, which must be running.
  - `on` turns on Windows' own automatic sign-in for the guest's lab account, from the next start. The kept password
    goes over SSH on standard input, is checked, and is stored as an LSA secret, never as the plain `DefaultPassword`
    value; a plain one left by setup is removed. If the machine inactivity limit or the screen saver would lock an
    idle session, that is turned off too, and the output says so.
  - `off` turns it off, deletes the secret and puts the idle lock back. A session already signed in stays signed in.
  - `status` shows on or off, the account, whether a plain `DefaultPassword` exists (never its value) and who is
    signed in at the console now.
  - **What it opens up:** while it is on, anyone who can open the guest's console is signed in as a local
    administrator, and an administrator in the guest can read the LSA secret back. The guest sits on libvirt's NAT
    network and holds no personal data. Turn it off with `win autologon off`.
  - A rebuild starts with it off again: setup's own sign-ins (three at most) are for the unattended install only.
- Windows, the desktop: `icesuite labkit win desktop [--timeout SECONDS] 'CMD'` runs a PowerShell command in the lab
  account's signed-in session. `win ssh` runs in session 0, which has no desktop, displays or Raw Input devices.
  - It waits for the end (600 s by default), then prints the output (stdout and stderr together) and returns the
    command's exit code: the last program's, or 1 if the last command failed. 124 means out of time, 125 that the
    command could not be run.
  - Nobody signed in: it says so and runs nothing. `win autologon on` keeps the account signed in.
  - It uses a scheduled task that runs only while the account is logged on, with the ordinary, not elevated, rights a
    program started from the desktop has. The task and its files are removed afterwards; if the connection breaks, a
    later run removes what is over an hour old.
  - A console window is open on the desktop while the command runs, so it can appear in screenshots.
- Windows, a whole visit: `icesuite labkit win visit` does one unattended visit and is the way to use the guest from a
  session that shares it:

  ```bash
  icesuite labkit win visit --as DisplayCaps --results ./out --setup build.ps1 --test live.ps1 --put src.tgz
  ```

  - Proven on the real guest on 1 Jan 2027, watched, with `windows/visit-proof.sh OUT_DIR`: nine short visits in one
    start of the guest that end with 0, 7, a throw, an exit code over 255 and a timeout on purpose, a check of the
    signed-in desktop, and then one visit that is killed. Run it again after a change to the visit or to `win desktop`.
  - A script over its time ends with the processes it started, as long as their parents still run. One that was
    detached goes on, and may hold the visit's folder until the guest is off.
  - On the desktop, `--test` (like `win desktop`) opens an empty console window that covers much of the screen while
    it runs: bring the window under test to the front, or minimise the console.
  - Steps: wait for a turn, start, copy in, `--setup` over SSH, `--test` on the signed-in desktop (needs `win autologon
    on`), fetch, clean up, shut down. Both scripts start in `C:/Users/lab/visit`, where the `--put` files are too, and
    leave what they want to keep in its `results` folder. The folder is deleted at the end. A script reports a failure
    with `exit N` or `throw`.
  - `--results` gets `visit.log` and `results/`, fetched after a failed step too (not after a signal).
  - The exit code is that of the first step that failed, and the last line names the step. 75: no turn within `--wait`
    minutes (120), nothing started. 124: a script ran longer than `--timeout` seconds
    (1800); the log then says "stopped after", which a script's own `exit 124` doesn't.
  - The lock covers the whole visit. Other visits wait; `win up`, `down`, `destroy`, `provision`, `check` and `autologon
    on|off` refuse and say who has the guest. `ssh`, `put`, `get`, `desktop` and `usb` stay open, because the visiting
    session may need them beside its test (a pad attached with `usb attach`, say): leave them alone
    in others' visits. `win status` names the visit.
  - A visit shuts down only the start of the guest it made itself. A second process, there before the start, does it if
    the visit is killed; the lock ends when that shutdown is done. Something that kills both at once (`systemctl stop`
    of the whole unit, a harness that kills the cgroup) leaves the guest on: run `win down`.
  - If the guest is still on at the end, or virsh can't say, the visit fails at `shutdown` and says to run `win down`.
  - **Updates:** `win down`, also at the end of a visit, first asks whether Windows is installing updates (`win updates`).
    If it is, `win down` waits up to 30 minutes, then ends with 76 and leaves the guest on, holding its place and memory. If
    Windows waits for a restart, the shutdown itself gets 30 minutes, because Windows may finish the update in it. If there
    is no clear answer, it says so and shuts down as usual. It never switches the guest off.
  - `win down` ends with 0 only when the guest is off or was never built. Otherwise it ends with 1 (76: see Updates), and its last line says
    why: who has the guest and since when, that Windows did not shut down, or that virsh gives no answer. A script has
    to look at the exit code: `win down | tail -1` ends with `tail`'s, unless `set -o pipefail` is on.
  - A visit or a copy whose process is gone holds nothing: the kernel drops its lock. Only a handover with `--keep`
    outlives its process, on purpose, and only until the guest goes off.
  - `--keep NEXT` leaves the guest running and says that NEXT has to shut it down. The lock ends, and other visits
    wait. It prints a token and writes it to the results folder's file `token`; give that to NEXT, who either works by
    hand and runs `win down --token TOKEN`, or runs `win visit --as NEXT --token TOKEN`, which takes the guest over and
    shuts it down at its end. Without the token, `win down` and `win destroy` refuse and a visit waits, even under the
    same name. A token works once. A kept guest stays on without a time limit, also after a failed script; if NEXT is
    gone, `win status` shows the token.
  - The guest limit and the memory rules are those of `win up`. If other guests start in the same seconds and pass the
    limit, the visit gives way and waits again. Every disk of the guest must be in the lab's pool.
  - The lab account's password is replaced in the output and the log; a fetched file that holds it as plain text is
    deleted and the visit fails. Archives are not looked into.
- Windows, is it installing updates: `icesuite labkit win updates`. Exit 0: no. 10: yes. 11: it waits for a restart to finish
  one. 12: don't know. 1: the guest is off. Only 0 is good enough before cutting the guest's power.
  - Two places are asked (`windows/updates.ps1`). Over SSH: whether TiWorker runs, and the two registry keys for a due restart.
    On the signed-in desktop: Windows Update itself, which refuses a caller over SSH with "Access is denied". So without
    automatic sign-in the answer is "don't know", unless the first place already saw something.
  - It uses ordinary rights. A question that is refused, fails or takes over a minute counts as "don't know", never as "no".
- Linux, one unattended visit to a project's own guest, run from that project's folder:
  ```
  icesuite labkit visit --as NAME --role main --results DIR --packages "xvfb xauth" \
    --step gate=scripts/gate.sh --step x11=scripts/gate-x11.sh --pull target/portable
  ```
  It waits for a turn, starts the guest, copies the working tree in, installs the packages, runs the steps, fetches the
  results and shuts the guest down, whatever happens. `icesuite labkit visit --help` lists the options.
  - **Turn:** the guest is off, a guest place is free and the memory rule holds (the same as `win up`, `lib/cap.sh`), and 50 GB
    are free in the lab's pool (`LAB_VISIT_FREE_GB`; checked again after every step). Until then one line names every
    reason, and a new one follows when they change. After `--wait` minutes (60): exit 75, and nothing was started. A
    guest that already runs is somebody else's: the visit waits and never touches it.
  - **Steps** decide by their exit code alone; words like FAIL in the output don't count. Steps find the `--put` files in
    `$VISIT_FILES`, and what they write to `$VISIT_RESULTS` comes home. A step can't reboot the guest.
  - **Results:** `visit.log`, `times.txt`, `commit.txt` (the commit, and whether uncommitted changes were tested), a log for
    each step, the package versions before and after, and `results/`. In the logs, the names and addresses of this computer
    and its user are replaced. What the steps write to `results/` is not looked into: scan it before it goes into a repository.
  - **Stopping it:** Ctrl+C, or a signal to `lab-visit.sh` itself. If that one is killed, a second process shuts the guest
    down. A signal to the `icesuite` command alone doesn't reach it: the visit then goes on to its end, and the guest
    still goes off. Something that kills everything at once leaves the guest on: run `icesuite lab down ROLE`.
  - The lock is between visits. `icesuite lab up`, `down` and `exec` don't know it, so leave a guest alone while it is
    visited. There is no `--keep`.
- Windows, a cold copy: the guest can't have a snapshot, so before something that may break it (a power cut on purpose)
  copy its disk while it is off. Ask the coordinating session first: it takes about 55 GB of the pool.
  - `icesuite labkit win copy make` copies the disk byte for byte to `lab-icesuite-lab-win11dev.cold-YYYYMMDD.qcow2` in
    the `VMDisks` pool, reads it back and compares. It refuses below 100 GB free, while the guest is on, and during a
    visit. `win copy list` shows the copies.
  - The firmware variables and the TPM state belong to root, so the copy does not hold them. `make` prints the one
    `sudo` command with which the owner adds them, as `….state.tar` beside the copy, while the guest is still off.
  - **Going back:** `win down`, then `win copy restore NAME`. It checks the copy, replaces the guest's disk and checks
    that too; the copy stays. If it fails, run it again. If there is a `.state.tar`, it prints the owner's command to
    put the firmware variables and the TPM state back; do that before the next start. Then `win up` and `win check`.
  - Without a `.state.tar` the restored disk starts with the guest's present firmware variables and TPM state. That
    is enough unless those were damaged too, or the disk is encrypted with BitLocker (`win ssh manage-bde -status`).
  - **The copy of 1 January 2027:** `lab-icesuite-lab-win11dev.cold-20270101`, disk only, without firmware variables and
    TPM state. It equals the guest's disk byte for byte (SHA-256) and `qemu-img check` found no errors; the checksum and
    the guest's definition lie beside it as `.sha256` and `.xml`, which `win copy delete` leaves there. Nobody has started
    Windows from it. To do that: `win down`, `win copy restore lab-icesuite-lab-win11dev.cold-20270101`, `win up`, `win
    check`. This replaces the guest's present disk, and Windows starts with the present firmware variables and TPM
    state. Its disk is encrypted, but BitLocker's protection was off, so it should need no key from the TPM.
  - `win copy delete NAME` once what it was made for has ended and the guest's disk check is clean.
- Windows, USB devices: `icesuite labkit win usb attach HOST:PORT` shows Windows a USB device that another lab guest
  offers with `usbredirect` (InputCaps' simulated pads); `win usb detach` takes it away.
  - Start `usbredirect` in the other guest before every attach: it ends with each connection. If nothing listens, attach
    says so and leaves nothing behind.
  - The address must be a guest's on the lab's network, and one device is attached at a time.
  - Only the running guest changes, never its saved definition. `win down` detaches first.
  - Windows lists the device within about 10 seconds (`Get-PnpDevice -PresentOnly`). Both guests count toward the cap.
- Kit: `icesuite labkit hw list` (profiles and their layers), `hw attach GUEST PROFILE [--layer 1|2]`, `hw list GUEST`,
  `hw detach GUEST [PROFILE]`. What hw attached is kept in `~/.local/state/icesuite-lab/hw/<guest>.json`.
- Scenarios: `icesuite labkit hw play GUEST SCENARIO [--speed N] [--repeat N]` runs `scenarios/<name>.txt` (devices,
  timed events, expectations; format in `lib/scenario.mjs`), writes a timeline to `~/.local/state/icesuite-lab/play/`,
  and with `--repeat 2` checks that both runs give the same timeline. Layer-3 devices are skipped and say so.
- Kit, layer 3 guest: `hw av up|down|status|destroy`; then `hw attach lab-icesuite-lab-av <sink profile>` (the sink's
  ELD over QMP, checked against `/proc/asound` in the guest), `hw sinks` (every sink profile, the P1 gate's sink
  half), and `hw play lab-icesuite-lab-av living-room` (the receiver included). Analog and USB audio run there too:
  `hw attach lab-icesuite-lab-av usb-headset` hot-plugs QEMU's usb-audio (UAC1) over QMP; `hw attach
  lab-icesuite-lab-av deck-speakers` puts an HDA codec on its own controller on the guest's command line
  (`av/boot.json`), so it is there from the next `hw av down` and `hw av up` (HDA codecs don't hot-plug), and
  `hw detach lab-icesuite-lab-av deck-speakers` takes it off again. Each is checked by its ALSA card names and a
  second of stereo PCM. The HDMI sink's card stays card 0. The Deck and desk scenarios play in full there.
- Matrix: `icesuite lab matrix [FILE] [--groups G,…] [--only N,…] [--skip N,…] [--list] [--out DIR] [--no-push]` runs a
  project's grouped lab tests from its `lab-matrix.json` (in the project folder): each entry's `run` in the
  project's guest (`where: guest`, by `role`, after one `lab push`) or on the host (`where: host`), under its
  `timeout`, with its `env`. An entry's `devices` (the av guest, a server, a pad) are held while it runs: another
  test holding one waits its turn (lock folders under `~/.local/state/icesuite-lab/locks/`, a dead holder's taken
  over; it says so every 5 min and gives up after 2 h). A log per test, `summary.json` and `summary.md` go to
  `~/.local/state/icesuite-lab/matrix/<project>-<time>/`; the last line is `matrix: P/T pass - …`; exit 0 when all
  pass. A `fixtures` entry runs first. This repository's own: `lab-matrix.json` (the checks CI runs).
- Harness: `icesuite lab harness PROJECT_DIR [--profile NAME] [--ref REF] [--only GATE,…] [--keep]` runs a library's gates in a clean
  guest: the newest volume of the profile's image (`icesuite-img-<kind>-*` in the pool), the commit's files from
  `git archive` (nothing uncommitted), the profile's `provision`, then each gate; the guest
  (`lab-icesuite-lab-harness-<project>`) is destroyed after unless `--keep`. The profile is the project's
  `.icesuite.json` `labkit.harness` (schema in `schemas/labkit.schema.json`) or this repository's
  `harness/<project>.json`: `harness/audiocaps.json` has AudioCaps' build-guest gates. Logs and the summary go to
  `~/.local/state/icesuite-lab/harness/<project>-<time>/`. `--profile NAME` picks `labkit.harnesses.NAME` or
  `harness/<project>-NAME.json` (guest `lab-icesuite-lab-harness-<project>-NAME`).
  A profile's `machine` sets the guest up before the tree is copied: `kernel: "generic"` (Debian's generic kernel; the
  cloud kernel has no sound drivers), `sound` (exactly these cards, by `virt-xml` on the shut-off guest: `ich9`,
  `ich6` and `ac97` HDA/AC97 cards with playback and capture, `usb` for QEMU's USB Audio UAC1 device), `modules`
  (`"name key=value …"`, loaded at boot) and `packages`. The guest is rebooted and checked (the kernel, each module,
  the card count) before the first gate. `harness/audiocaps-capture.json` (`--profile capture`) is AudioCaps'
  capture guest: two ich9 cards, USB Audio, snd-virmidi at index 10 and snd-seq-dummy; its gates run without a
  sound server first, then with PipeWire, then with PulseAudio. The sandbox gate stays out: its Snap half needs the
  Ubuntu guest.
- Walk (the QA crawler): `icesuite labkit walk TARGET [--input mouse,keys] [--budget-min N] [--per-kind N]` walks
  `walk/targets/TARGET.json` from inside the server guest (the server on its loopback, the setup's generated
  credentials read there, headless Chromium installed in the guest on first use) and brings back
  `report.md`, `report.json` and screenshots to `~/.local/state/icesuite-lab/walk/<target>-<time>/`. Exit 0 when
  every walk is complete. Targets: `romm` (IceRom's web UI) and `jellyfin` (Jellyfin's own web UI, a sign-in by
  script and hash routes). A sign-in is a form or a list of steps (`load`, `wait`, `fill`, `eval`, `reconnect`).
  An app with its own Chromium (IceFin Player's Qt WebEngine) is walked in its guest beside the running app:
  ```
  DISPLAY=:99 QT_QPA_PLATFORM=xcb icefin-player --config-dir=$(mktemp -d) --windowed --tv --disable-gpu \
    --remote-debugging-port=9333 &
  WALK_SERVER=http://SERVER:8096 python3 walk/crawl.py walk/targets/icefin.json --cdp 9333 \
    --creds ~/servers/creds.json --out ~/walk-icefin
  ```
  The `icefin` target starts at `#/home` on whatever page the app shows, fills its connect screen with
  `WALK_SERVER`, signs in by script, and re-attaches to the app's page after each reload; `--creds` (or
  `WALK_USER` and `WALK_PASSWORD`) is that server's generated sign-in, never printed. Findings a person has judged
  go in `walk/judged.json`.
- Arrows walk (a TV layout): `--input arrows`, or a target's `"inputs": "mouse,arrows"` (as `icefin`). Where the
  arrow keys move focus and Tab doesn't, the keyboard walk maps focus from a fresh load of each screen by ArrowUp,
  Down, Left and Right, as the pad walk does with the D-pad. It checks that focus can be seen on each control it
  reaches, presses each with Enter, and leaves with the target's `arrows.back` (default Escape). `arrows.wake` is a
  first press for a page that focuses nothing until a key is pressed; `arrows.setup` and `teardown` run around the
  walk (the `jellyfin` target switches Jellyfin's web UI to its TV layout). A fresh load of a hash-routed screen is a
  real reload, and replayed presses wait until the layout's first focus settles. On a screen that scrolls after focus moves (the target's `arrows.scrolling`, a pattern on the route; `icefin` has `#/livetv`, whose guide scrolls), focus is read after each press only once it, its box and every scroll offset around it stay still (up to `arrows.scroll_settle`, 3 s), so a guide still scrolling can't make a control look skipped. The map moves between controls by
  presses it already knows, reloading only when they don't lead there. Findings: `focus-invisible`, `arrows-skips`
  (a control the arrows never reach, info), `arrows-no-response` (the arrows moved focus nowhere). About 3 to 4
  minutes a screen (each control tried from a reload): give a TV app a 45 to 60 minute budget.
- Pad walk: `icesuite lab walk TARGET --input pad [--pad xbox-series|8bitdo-pro2|steam-virtual]` drives a real pad
  in the server guest (`kit/pad.py PROFILE --control FIFO`, a uinput family, under a systemd unit) into Chromium
  with a window on Xvfb. A udev rule gives joystick nodes to the walker. From a fresh load of each screen the D-pad
  maps which controls focus reaches and by which presses; each is pressed with A and left with B (the target's
  `pad` block: `activate`, `back`, `wake`, `settle`, and `setup`/`teardown` scripts around the pad walk). Findings:
  `pad-unseen` (the page's Gamepad API shows no pad), `pad-no-response` (it does, but the D-pad moved nothing),
  `pad-skips`. Tested 17 Dec: the page sees the pad's connect, D-pad and A as the standard mapping; Jellyfin's web
  UI (desktop or TV layout) and RomM 5.5's console don't move focus by pad there (`pad-no-response`). IceFin
  Player reads the pad through SDL, not the Gamepad API: its pad walk runs beside the app in its guest. The server guest needs Debian's generic kernel for uinput: `icesuite lab server kernel` moves it
  there once (one reboot; the servers come back on their own). uhid pads (DualSense, Switch Pro) take no presses
  yet.
- The P4 gate, option (c): `qemu/fresh-guest.sh [--keep]` makes a fresh guest from the newest hw image, installs the
  built package there, runs `qemu check`, then `hw av up` and `hw sinks` inside it (nested), and brings the rows back to
  `~/.local/state/icesuite-lab/gate/p4-fresh-<time>/`; `node qemu/compare-sinks.mjs A.json B.json` compares two
  `hw sinks` runs row by row. `hw av` runs on a machine without libvirt with `ICESUITE_AV_IMAGE` (a readable hw image)
  and `ICESUITE_AV_DIR` (the folder for its overlay). Evidence in `docs/gates/P4.md`.
- Kit, layer 3 package: `icesuite labkit qemu build` (the package, in a clean short-lived guest), `qemu install` and
  `qemu remove` (on a host, with sudo), `qemu check`, `qemu status`. The package installs under `/opt/icesuite-qemu`,
  beside the system QEMU, never over it.

## Hosted runners: CI-only jobs

Builds, unit tests and lint run on GitHub's hosted runners through icesuite-release's reusable workflows, not in
lab guests. They never get devices: no kit profiles, no IceSuite QEMU, no shared servers, no Windows guest. Anything
that needs one runs in the lab (`icesuite lab matrix`, `harness`, `walk`).

What a project adds, in `.github/workflows/` (pin each workflow by commit SHA, never a branch, as icesuite-release's
PUBLISHING.md shows; give the job only `contents: read` unless the workflow says it needs more):

- Unit tests and lint: a plain job of its own on `ubuntu-24.04` (this repository's `ci.yml` is one: `npm test`,
  shellcheck, `kit/check.py`). No reusable workflow is needed for these.
- A Flatpak app: `uses: Stealthx3/icesuite-release/.github/workflows/flatpak.yml@<sha>` with `manifest`, `app-id`,
  `runtime`, and `run-tests: true` to run the manifest's tests in the build sandbox; `flatpak-builder-lint` runs by
  default (`lint-allow` for errors the app accepts). It uploads the OSTree repository and a bundle per arch.
- A container image: `image.yml` with `image` (and `dockerfile`, `platforms`); it builds and scans with Trivy.
- A Windows app: `windows.yml` with `app`, `name`, `version`, `build`, `output` and `exe` (`selftest` runs the
  installed exe once), on `windows-2025`.
- A Jellyfin plug-in: `jellyfin-plugin.yml` with `project`, `name`, `slug`, `guid` and `version`.

Each workflow's inputs are documented at its top in icesuite-release. A job that needs the lab (a device, a server,
a real display) stays out of CI and goes in the project's `lab-matrix.json`.

## Adding a host later

Today the lab is one host, this workstation (owner, 24 Dec: the spare PC is the Windows hardware test machine). To
add one later (about an hour, the owner's steps where sudo is needed):

1. On the new host: libvirt with KVM, the user in the `libvirt` group, the `default` network, and a storage pool named
   `VMDisks` on its data drive (never libvirt's `default` pool). Copy the base volumes it should run into that pool.
2. Install the IceSuite QEMU there: copy the package (`~/.local/state/icesuite-lab/qemu/icesuite-qemu_*.deb`) over,
   then `sudo apt-get install -y ./icesuite-qemu_*.deb`, and run `bash qemu/check.sh` from a checkout there.
3. From this workstation: an ssh key login to the new host with no prompt, so `virsh -c qemu+ssh://USER@HOST/system
   version` answers.
4. In `~/.config/icesuite/machine.json`, add `lab.hosts` with **both** hosts (once `lab.hosts` exists, only the hosts
   in it are used), for example:
   ```json
   "hosts": {
     "workstation": { "uri": "qemu:///system", "qemuIcesuite": true },
     "spare": { "uri": "qemu+ssh://USER@HOST/system", "ssh": "USER@HOST", "memoryMb": 32768, "qemuIcesuite": true }
   }
   ```
5. `icesuite labkit hosts`: both rows reachable, the pool running, the QEMU `yes`. Then `icesuite labkit place` chooses
   between them, and a project pins one with `LAB_HOST=<name>` in its lab env.

The layer-3 guest (`hw av`) runs on the host it is started on, as a plain QEMU process, so starting it on another
host means running labkit there.

## Why the layer-3 guest is not a libvirt guest

libvirt can't start `/opt/icesuite-qemu/bin/qemu-system-x86_64` on this host: the AppArmor profile of libvirt's
daemon lets it execute only the system QEMU ("cannot execute binary …: Permission denied", on qemu:///system and
qemu:///session alike). Even past that, each system guest's own AppArmor profile would keep its QEMU from the
sink's ELD and capture files. Rather than loosen AppArmor, `hw av` runs the package's QEMU as a plain process under
the user, as IceFin Player's tier runs its QEMU today. It reads a user-readable copy of the hw image
(`icesuite-session-hw-<date>.qcow2`; the pool's images belong to libvirt-qemu), keeps its overlay in the lab pool,
and `hw av up` and `labkit guests` count it toward the guest limit. If the owner wants it as a libvirt guest
later, that needs a local AppArmor rule for the daemon (`/etc/apparmor.d/local/`) and per-guest file access: an
owner step, not needed for the gate.

## Which kit features need the generic kernel

Every base image except `hw` (`lab-base-debian13` and the five `icesuite-img-{rust,qt,kotlin,dotnet,web}-*`) boots **Debian's cloud kernel**
(`*-cloud-amd64`), which has no DRM driver and no uinput. For a guest that uses the kit:

| Kit feature | Cloud kernel | Needs `linux-image-amd64` |
| --- | --- | --- |
| Display profiles, layer 2 (`hw attach GUEST hdr-pq-1080p`) | no: no `/sys/class/drm` | yes (virtio-gpu) |
| Display profiles, layer 1 (resolution) | the setting applies, but the guest has no display driver to use it | yes, to see it in the guest |
| Pads over uhid (DualSense, Switch Pro) | yes: hid-playstation, hid-nintendo bind | no |
| Pads over uinput (Xbox Series, 8BitDo Pro 2, Steam Virtual Gamepad) | no: no `/dev/uinput` | yes |
| IR remotes (rc-loopback, ir-keytable, ir-ctl) | no: no rc-loopback | yes (the `hw` image has the tools) |
| HDMI sinks, layer 3 (snd-hda-intel, snd-hda-codec-hdmi) | no: no sound drivers (IceFin's tier found the same) | yes (the av guest runs the `hw` image) |

To switch a guest: `sudo apt-get install linux-image-amd64 && sudo apt-get purge 'linux-image-*cloud*'`, then
reboot (take a snapshot first), or start the guest from the `hw` base (`LAB_BASE=hw` in its lab.env): the generic
kernel as the default, `uinput` and `uhid` loaded at boot, and evtest, libinput-tools, v4l-utils, ir-keytable, lirc,
strace and edid-decode installed (`images/hw.sh`, PLAN 0.8). `hw` names the missing piece when a guest can't take a profile.
- Audit: `icesuite labkit guests` (or `--json`); with devkit 1.2.0+ also `icesuite lab guests`, and `icesuite audit` runs it
- With devkit 1.2.0+ every `icesuite labkit X` is also `icesuite lab X`

## Host exceptions

- **The Windows 11 development guest (interim, until the VM Lab Standard's UEFI/TPM draft is decided).**
  Windows 11 needs UEFI with Secure Boot and a TPM 2.0. The guest is made by `windows/win11-dev.sh`, not by
  `lab.sh`: OVMF firmware with Microsoft's enrolled keys, an emulated TPM 2.0 (swtpm), its disk in the lab
  pool, no cloud-init, OpenSSH instead of `lab-run`, and no internal snapshots (libvirt can't take them
  with UEFI NVRAM): it is reverted by rebuilding from the script. The install disc is the official Windows 11
  ISO from the host's read-only install-media pool, unactivated (owner, 24 Dec), or with `WIN_MEDIA=eval`
  Microsoft's 90-day Enterprise evaluation. It counts toward the guest cap.
  The standard change is drafted for the coordinating session (UEFI firmware, external snapshots or revert
  by rebuild, a console feed that isn't `lab-run`).

## Log

- 2026-12-17: `lab-icesuite-lab-main` moved to Debian's generic kernel (snapshot `pre-generic-kernel` before it), so
  it can take every layer-2 profile; `hw` tested on it (PLAN 1.2).
- 2026-12-17: lab set up (`lab.env`, `lab.server.env`, `lab.image.env`, `windows/win11-dev.env`). No guest
  built: the lab pool's drive is full and guests on it are paused with an I/O error (parked for the owner).
- 2026-12-17: space freed by the owner. Every build checks a 40 GB free-space floor (`lib/space.sh`,
  `LAB_FREE_FLOOR_GB`). The host's SSH agent refuses to sign, so lab commands run with `SSH_AUTH_SOCK=`
  (the key file is used directly). Server guest built: Jellyfin 12.4 on :8096, 10.11 remapped to :18096,
  8/9 and 9/9 plug-ins active (SSO has no 12.4 build; the icesuite-server fork covers it). Rust image
  `icesuite-img-rust-20261217.qcow2` built (4.4 GiB), booted fresh and passed its smoke check; added to
  this machine's bases as `rust`. The server guest was shut down to make room under the cap; `icesuite labkit
  server up` restarts it. Windows guest disk capped at 80 GB thin.
- 2026-12-17: Windows 11 development guest built from `windows/win11-dev.sh` (Windows 11 Pro 25H2, build
  26200, unattended, unactivated: no expiry). Toolchains from `windows/provision.ps1`: Visual Studio 2022
  Build Tools 17.14 (MSVC, CMake, Ninja), Qt 6.8.3 for MSVC 2022, Microsoft OpenJDK 21, Gradle 8.14.3,
  Rust 1.100.1 (x86_64-pc-windows-msvc), .NET SDK 10.0.405 and 9.0.321. WS1 gate (`win check`): msvc, qt6,
  jdk+gradle, rust-msvc and dotnet all ok. Disk: 28 GiB used of an 80 GB thin cap. Windows ignores the
  ACPI power button with a user logged on, so `win down` shuts it down over SSH. Shut off after the gate.
- 2026-12-17: all five images rebuilt at a 14 GiB virtual size (project guests need `LAB_DISK_GB` ≥ 14) and
  verified in fresh guests (`images/verify.sh`); added to this machine's bases as rust, qt, kotlin, dotnet, web.
  AudioCaps' gate passed on a scratch clone on the rust image (`docs/gates/P0.md`).
- 2026-12-17: server guest now also runs RomM 5.5.2 (:8080) and Grimmory v3.6.0 (:6060), each a podman pod
  with its own MariaDB, set up unattended (admin `lab`, password only in the guest's `~/servers/creds.json`),
  seeded with generated cartridges and books. Containers use `--restart=always` with the user's
  `podman-restart` service, so all four servers return after a reboot (tested). Shut down after the unit.

