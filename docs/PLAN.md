# icesuite-lab plan

**Replanned 17 December 2026.** The working plan for icesuite-lab 1.0, from the binding development plan
(IceSuite master plan, Phase 1c and WS1; `plan/components/lab.md` in the planning folder). The work started
on 17 December, two weeks late, so the phases are re-dated below and reordered by what other sessions wait
for: the shared Jellyfin test-server guest (IceTube, the release session's plug-in channel), the Rust base
image (InputCaps), and the audit pieces the Phase 2 workspace audit needs in weeks 5–6. The master plan's
20 December milestone for P4 cannot hold; the new dates are proposals for the coordinating session. Each
phase ends at a gate the owner reviews. The progress page is generated from the checkboxes below.

**17 December:** the lab pool's drive was full and was cleared the same day (SITTING-QUEUE row 47). Every
build now checks a 40 GB free-space floor first (`lib/space.sh`).

## Phase 0 — Scaffold, plug-in and the Rust image (17–23 Dec)
- [x] **0.1** Repository with MIT (tooling) and GPL-2.0-or-later (`qemu/`), README, decision log, changelog, VM Lab Standard v1.4 vendored
- [x] **0.2** `.icesuite.json` pinning devkit 1.1.0; the `labkit` section and its schema; a devkit plug-in adding `icesuite labkit`
- [x] **0.3** Build scripts for the five Linux base images (Rust library, Qt app, Kotlin app, .NET plug-in, web stack), each with a smoke check
- [x] **0.4** The Rust image built from its script (`icesuite-img-rust-20261217`, base `rust`); offered to InputCaps, which keeps its generic-kernel guest
- [x] **0.5** The other four images built from their scripts; every image boots a fresh guest and passes its smoke check (`images/verify.sh`)
- [x] **0.6** devkit forwards `icesuite lab image|hw|server|…` to this plug-in, so `labkit` becomes `lab` (devkit 1.2.0, devkit#26; this plug-in declares them since #3)
- [x] **0.7** Gate: each image builds from its script on the workstation, and AudioCaps' guest rebuilt from the Rust image passes its own gates. Passed 17 Dec (`docs/gates/P0.md`); accepted by the owner 17 Dec
- [x] **0.8** The `hw` base image (`icesuite-img-hw-20261217`, base `hw`): Debian's generic kernel as the boot default, `uinput` and `uhid` loaded at boot, DRM (virtio-gpu), vivid and rc-loopback, and evtest, libinput-tools, v4l-utils, ir-keytable, lirc, strace, edid-decode; passes `image smoke hw` in a fresh guest. Today's other bases boot Debian's cloud kernel, which has none of these (found 17 Dec, PLAN 1.2)

## Phase W — The Windows 11 development guest, WS1 (17–22 Dec)
- [x] **W.1** Build script: UEFI with Secure Boot, a TPM 2.0, unattended install from Microsoft's official ISO, OpenSSH, driven from the host
- [x] **W.2** Toolchains script: MSVC (Build Tools), Qt 6 for MSVC, JDK 21 and Gradle, Rust's MSVC target, .NET 10 and 9
- [x] **W.3** The UEFI/TPM change to the VM Lab Standard drafted for the coordinating session; interim host exception in `docs/LAB.md`
- [x] **W.4** The guest built and provisioned from the scripts (17 Dec; 28 GiB of its 80 GB thin disk)
- [x] **W.5** Gate: the guest is built from a script; each toolchain builds a hello-world; its licence state is recorded (unactivated, no expiry). Passed 17 Dec; accepted by the owner 18 Dec

## Phase 2 — Servers first, then scenarios (17 Dec – 3 Jan)
- [x] **2.1** The shared server guest's scripts: Jellyfin 12.4 and 10.11 in rootless podman, seeded test media, plug-ins (copied from IceFin Player)
- [x] **2.2** Port check and remapping with one address map: `server up`, `server ports`, `server url jellyfin@12`, `--port`
- [x] **2.3** The server guest up with Jellyfin 12.x for IceTube and the release session's plug-in channel (12.4 on :8096, 10.11 remapped to :18096)
- [x] **2.4** RomM 5.5.2 and Grimmory v3.6.0 with generated test cartridges and books, set up unattended; all four servers come back after a guest reboot
- [x] **2.5** `hw play` and the living-room, Deck and desk scenarios (3 Jan). Done 17 Dec: `hw play` with a timeline and `--repeat` replay; the three scenarios pass in full on the layer-3 guest, twice with matching timelines: the living room (4K HDR TV, eARC receiver, DualSense, an IR remote through rc-loopback), the Deck (its panel, Steam's pad, its speakers as an HDA codec) and the desk (SDR monitor, USB keyboard and mouse, USB headphones as a UAC1 headset)
- [x] **2.6** Gate: IceFin Player's lab matrix passes against the shared server guest; each standard scenario's timeline matches (3 Jan). Evidence 24 Dec (`docs/gates/P2.md`): IceFin's `app` group 23/23 against the shared Jellyfins (with its HDR10+ and Dolby Vision clips added), the scenarios' timelines matching (2.5); accepted by the owner 24 Dec

## Phase A — Audit pieces for the Phase 2 workspace audit (17–23 Dec)
- [x] **A.1** `icesuite labkit guests`: every lab guest on both URIs, the 3-guest cap (IceSuite only), guests paused on an error, disks outside the lab pool, pool space; Markdown or JSON in devkit's audit levels
- [x] **A.2** devkit's `icesuite audit` runs plug-in checks (devkit 1.2.0), so the lab findings join the one report

## Phase 1 — Kit and QEMU package (28 Dec – 3 Jan)
- [x] **1.1** The 45 sink profiles moved (byte-identical ELDs to IceFin Player's), plus eARC, ARC and UAC2; the conformity check (`kit/check.py`, in CI)
- [x] **1.1b** Display (EDID, `edid-decode --check`) and controller (HID) profiles: the HDR and SDR displays of IceFin Player's headless HDR tests, the five pad families of its virtual pads; in `kit/check.py`
- [x] **1.2** `hw attach`, `detach` and `list` for layers 1–2: displays at layer 1 (the virtio display's resolution) and layer 2 (the profile's exact EDID through `drm.edid_firmware`), the five pads at layer 2 (uhid, uinput); HDMI sinks wait for layer 3, the UAC2 DAC stays data
- [x] **1.3** The QEMU Debian package in `/opt/icesuite-qemu` with `qemu install` and `qemu check` for layer 3: `icesuite-qemu 10.0.6+icesuite1` (16 MB) built in a clean guest, checked in a guest beside Debian's own QEMU; installing it on this workstation is the owner's step (sudo)
- [x] **1.4** Gate: IceFin Player's Virtual AV rows and the 40 public sinks give the same results through `icesuite lab hw` as through today's tier. Passed 17 Dec (`docs/gates/P1.md`): 198/198 rows (161/161 public-sink rows) and 47/47 sinks, as today's tier; accepted by the owner 17 Dec

## Phase 3 — Walk, harness, matrix (4–10 Jan)
- [x] **3.1** The QA crawler generalized from IceFin Player's walker. Started 17 Dec: `walk/crawl.py` and `icesuite lab walk` (mouse and keyboard, screenshots, findings, judged rules); IceRom's web UI (RomM 5.5) walks to completion by both. Then app targets (sign-in steps, `--cdp` start from the app's page, menus; `jellyfin` walks to completion by mouse and keys; `icefin` target written, #21) and the pad walk (`kit/pad.py --control`, `--input pad`, `server kernel`, #22); done 24 Dec: `icefin` walks to completion by mouse beside IceFin Player in its guest (10 screens; Tab doesn't drive its TV layout, the SDL pad walk is a follow-up)
- [x] **3.2** The library harness from AudioCaps' gates; `icesuite lab matrix`. Started 17 Dec: `icesuite lab matrix` (lab-matrix.json, device locks, summaries) and `icesuite lab harness` (a commit in a clean guest from a base image; AudioCaps' build gates pass 3/3). Done 24 Dec: a profile's `machine` (generic kernel, emulated HDA and USB Audio cards, modules); AudioCaps' capture-guest gates pass 7/7 at 1.1.2 (`harness/audiocaps-capture.json`); its sandbox gate stays in its own guests (the Snap half needs Ubuntu)
- [x] **3.3** Gate: the crawler walks IceFin Player and IceRom's web UI to completion; AudioCaps' gates pass through the harness. Evidence 24 Dec (`docs/gates/P3.md`): both walks complete, AudioCaps 1.1.2's gates 3/3 and 7/7; accepted by the owner 24 Dec (the complete IceFin arrows walk added when it runs)

## Phase 4 — Hosts and 1.0 (11–17 Jan)
- [x] **4.1** The host list and placement; hosted runners take CI-only jobs through icesuite-release's workflows. Done 25 Dec: `labkit hosts` and `labkit place` (machine.json `lab.hosts`, `schemas/hosts.schema.json`; with no list, this machine is the one host), the hosted-runner and adding-a-host sections in `docs/LAB.md`; devkit's `lab up` hook that calls `place` is devkit's
- [x] **4.2** Option (c) (owner, 24 Dec: no second host for now; the spare PC is the Windows hardware test machine): a fresh lab guest from a base image installs the QEMU package (`qemu install`) and passes `qemu check`; adding a host later is a section in `docs/LAB.md`. Done 25 Dec (`qemu/fresh-guest.sh`): installed and `qemu check` 0 failing on a fresh hw guest
- [x] **4.3** Gate (option (c)): the QEMU package installs and passes `qemu check` on a fresh lab guest, and a guest with the HDMI sink there gives the same Virtual AV results as on the workstation's QEMU; tag 1.0 (owner). Evidence 25 Dec (`docs/gates/P4.md`): 47/47 sinks on the fresh guest's QEMU, the same as the workstation's, row for row; accepted by the owner 27 Dec, 1.0 tag approved

## After 1.0
- [ ] **5.1** `win down` asks whether Windows is installing updates before it shuts down. One question for this and for
  icesuite-manager's visit script, which uses it before cutting the power.
  - **The question,** a command of its own in `win11-dev.sh`: Windows Update is asked in the signed-in session
    (`win desktop`), because over SSH it refuses (`CreateUpdateInstaller`, "Access is denied", seen 1 Jan). The two
    registry keys for a waiting restart and TiWorker can be read over SSH.
  - **Its answers,** each with its own exit code and words: quiet, installing, waiting for a restart, and don't know. Anything
    refused, thrown or timed out is "don't know", never "quiet". With nobody signed in, it is "don't know" too. Ordinary rights
    only; if they aren't enough, the answer stays "don't know".
  - **`win down`:** on "installing" it waits, and after a limit ends with an error and leaves the guest on. On "don't know" it
    says so and shuts down, as it does today. On "waiting for a restart" it says so and shuts down. `win visit` ends through the same code.
  - **The power cut** is stricter: the manager's script cuts only on "quiet".
  - **Open:** how long `win down` waits (proposal: 30 minutes), and whether ordinary rights are enough for the question; the
    first visit with it shows that.
  - **Tests:** the made-up guest gives each of the four answers, a refusal and a time-out; then once in the real guest.
