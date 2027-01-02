# Changelog

## [Unreleased]

- Windows: `win autologon on|off|status`: Windows' own automatic sign-in for the guest's lab account, for live tests that need a signed-in desktop; the password goes over SSH on standard input and is kept as an LSA secret.
- Windows: `win up` and `win build` read the guest limit and the memory reserve from machine.json, as `lab.sh` does; a fourth guest needs 32 GB available. An edit of `win11-dev.sh` no longer reaches a command that is already running.
- Windows: `win up` keeps waiting while the guest has no address yet, instead of ending at its first try.
- Windows: `win usb attach HOST:PORT` and `win usb detach`: a USB device another lab guest offers with usbredirect, in the running Windows guest only.
- Windows: `win desktop CMD`: a PowerShell command in the lab account's signed-in session, with its output and exit code.
- Windows: `win visit`: one unattended visit to the guest under a lock: start, copy in, setup, test on the desktop, results, clean-up, shutdown; the exit code is the first failed step's. `win up`, `down` and `destroy` refuse during a visit.
- Windows: `windows/visit-proof.sh`: proves `win visit` on the real guest, each exit code on purpose and the signed-in desktop.
- Windows: `win visit --keep` hands the guest on with a token; `win down`, `win destroy` and the next visit need it.
- Windows: `win copy make|list|restore|delete`: a checked cold copy of the guest's disk in the lab's pool, and the way back.
- Windows: a `win visit` setup script or a `win desktop` command that runs over its time now ends in the guest too, with what it started; it used to go on there and block the next visit.
- Windows: `win down` and `win destroy` end with an error when virsh can't describe the guest or gives no answer; that used to pass for "not built", exit 0, with the guest still on.
- `icesuite labkit visit` (also `icesuite lab visit`): one unattended visit to a project's own Linux guest: waits for a place, memory and disk space and says what it waits for, runs the steps, fetches the results, and always shuts the guest down. `lib/cap.sh` holds the guest list and the limit that it shares with `win up`.
- `hw av up` uses `lib/cap.sh` too: machine.json's `maxGuests` instead of a fixed 3, the memory rule, and a refusal when virsh gives no answer. The count now sees guests that run without libvirt, such as the av guest, and a computer without libvirt's system or session service can still start its first guest.
- Windows: `win updates` says whether Windows is installing updates or waits for a restart, each answer with its own exit code. `win down` and the end of a visit ask it first: they wait up to 30 minutes for an installation, then leave the guest on (exit 76), and give a shutdown that may finish an update 30 minutes instead of 5.

## [1.0.0] - 2026-12-27

The first release: IceSuite's shared test lab as an icesuite-devkit plug-in. All four phase gates passed and were accepted by the owner (P0 and P1 17 Dec, P2 and P3 24 Dec, P4 27 Dec; evidence in `docs/gates/`).

- Scaffold: devkit 1.1.0 plug-in (`icesuite labkit`), VM Lab Standard v1.4, decision log, replanned PLAN.
- Base images: build scripts for the Rust, Qt, Kotlin, .NET and web images, flattened into dated volumes.
- Servers: the shared server guest with Jellyfin 12.4 and 10.11, port check and remapping, one address map.
- Windows: the Windows 11 development guest (UEFI, Secure Boot, TPM 2.0, unattended) and its toolchains.
- Built 17 Dec: the server guest (Jellyfin 12.4 :8096, 10.11 :18096), the Rust image, and the Windows 11 guest (WS1 gate passed).
- A 40 GB free-space floor before every build (`lib/space.sh`).
- Images: all five built at a 14 GiB virtual size and verified in fresh guests (`images/verify.sh`); AudioCaps' gate passes on the Rust image.
- Servers: RomM 5.5.2 and Grimmory v3.6.0 as pods with their own MariaDB, set up unattended with generated seeds; every server survives a guest reboot.
- Kit: the 45 HDMI sink profiles from IceFin Player (identical ELDs), new eARC receiver, ARC TV and UAC2 DAC profiles, and `kit/check.py`, the profile conformity check (in CI).
- Review fixes: full-length generated secrets; `creds.json` created with mode 600.
- Kit: display profiles (HDR PQ/BT.2020 and SDR 1080p EDIDs built by `kit/edid.py`, `edid-decode --check` clean) and the five controller families (DualSense and Switch Pro HID descriptors, Xbox, 8BitDo and Steam evdev pads), in `kit/check.py`.
- Kit: `icesuite lab hw list|attach|detach` for layers 1–2: a display's resolution (layer 1) or its exact EDID (layer 2), and the five pads as uhid or uinput devices in the guest (`kit/pad.py`, `kit/hw_guest.py`).
- QEMU: the IceSuite QEMU package (QEMU 10.0.6 with `hda-hdmi-sink`, under `/opt/icesuite-qemu`), built in a clean guest; `icesuite lab qemu build|install|remove|check|status`.
- Images: `hw`, a base for hardware tests: Debian's generic kernel as the default (DRM, uinput, vivid, rc-loopback) and the input and video tools; registered as base `hw`.
- Scenarios: `icesuite lab hw play` and the living-room, Deck and desk scenarios at layers 1–2 (display unplug and replug, pads, stock USB keyboard and mouse hot-plug), with replay checking; a 1280x800 panel display profile.
- Layer 3: `icesuite lab hw av` (the guest on the IceSuite QEMU with the HDMI sink), sink profiles attached over QMP and checked in the guest, `hw sinks` (47/47), audio in scenarios; the living room with its receiver.
- Docs: how devkit finds this plug-in (`ICESUITE_PLUGIN_PATH`), `node bin/labkit.mjs` as the form that always works, and the direct `apt-get` lines for the owner's QEMU install; `hw` in the labkit schema's image list.
- Kit: an IR remote profile (RC-6 MCE) through rc-loopback at layer 2 (`press` events and `key` expectations in scenarios) and a 4K HDR TV profile (HDMI 2.0); the living room in full.
- P1 gate: passed through `icesuite lab hw` (198/198 Virtual AV rows with IceFin Player, 47/47 sinks), waiting for the owner. `hw av`: QEMU's stderr kept, earlier captures moved aside, audio/video groups and HDA power-save off for new guests; the lab's ssh uses only the lab key.
- Kit: the Deck's speakers (an analog HDA codec, on the av guest's command line) and the desk's USB headphones (UAC1, hot-plugged over QMP), checked by ALSA card names; stock USB keyboard and mouse over QMP on the av guest; the Deck and desk scenarios in full.
- Windows: `win build` installs from Microsoft's Windows 11 Enterprise evaluation ISO by default (found in the install-media pool's folder, or `--iso FILE`), with no product key; the retail ISO and the generic Pro key stay as `WIN_MEDIA=retail`.
- Walk: the QA crawler (`walk/crawl.py`, `icesuite labkit walk`): every screen of a web interface by mouse and keyboard, screenshots, a report with findings and judged rules; IceRom's web UI (RomM 5.5) as the first target.
- Walk: app targets: a sign-in as steps (load, wait, fill, eval, reconnect), a start taken from a running app's page (`--cdp`, `--page`), the `jellyfin` target (Jellyfin's web UI, hash routes, sign-in by script) and the `icefin` target (IceFin Player beside its app); `WALK_ORIGIN` keeps a target's path on the server's resolved port; a mouse walk tries the items of a menu a press opens in place.
- Walk: the pad walk (`--input pad`, `--pad PROFILE`): a uinput pad driven through `kit/pad.py --control FIFO` into a windowed Chromium; D-pad focus mapping, A to press, B to go back; `server kernel` puts the server guest on the generic kernel.
- Audit: `icesuite labkit guests` reports the guest cap, paused guests, disks outside the pool and pool space.
- Matrix and harness (3.2): `icesuite lab matrix` (a project's grouped lab tests from its `lab-matrix.json`, shared devices held by lock, `summary.json` and `summary.md`) and `icesuite lab harness` (a library's gates on a commit in a clean guest from a base image; AudioCaps' build-guest gates in `harness/audiocaps.json`); `labkit.harness` in the schema.
- Windows: the guest cap ignores lab-ti-*, LAB_MAX_GUESTS_IGNORE and machine.json's lab.maxGuestsIgnore, so other projects' guests needn't block it.
- Harness: a profile's `machine` (generic kernel, sound cards, modules, packages) and `--profile`; AudioCaps' capture-guest gates in `harness/audiocaps-capture.json` (two ich9 HDA cards, USB Audio, snd-virmidi), all but the sandbox gate.
- Walk: an app target's relative start is joined after sign-in (IceFin Player's first page is `qrc:`); `icefin` walks to completion by mouse beside IceFin Player; `server creds --pipe` refuses a file too. P3 gate evidence in `docs/gates/P3.md`.
- Servers: `server map [--json]` (servers by name with host and port) and `server creds --pipe` (the generated credentials piped into another guest, never shown on the host), with the recipe for IceFin Player's matrix against the shared server guest (2.6).
- Windows: `win put` and `win get` (scp to and from the Windows guest), so sessions stop writing scp lines by hand.
- Hosts (4.1): `icesuite labkit hosts` (each lab host: libvirt, the VMDisks pool, free memory, guests against the cap, the IceSuite QEMU) and `icesuite labkit place` (`LAB_URI=… LAB_HOST=…`, exit 0/3/2), from machine.json `lab.hosts` (`schemas/hosts.schema.json`); docs for hosted runners and for adding a host later.
- Walk: on screens that scroll after focus moves (`arrows.scrolling`; IceFin's `#/livetv`), the arrows walk reads focus only once the scroll has stopped (IceFin's Live TV arrows-skip didn't reproduce: the guide was still scrolling).
- P4 gate, option (c): `qemu/fresh-guest.sh` (the QEMU package on a fresh hw guest: installed, `qemu check`, `hw sinks` nested) and `qemu/compare-sinks.mjs`; `hw av` runs without libvirt (`ICESUITE_AV_IMAGE`, `ICESUITE_AV_DIR`). Evidence in `docs/gates/P4.md`: 47/47, the same as the workstation.
- Guests: the cap counts IceSuite's own guest names (`lab-ice*`, the three caps libraries, `lab-jfsso-*`, IceRom's `themeable-*`, `argosy-lab-*`) instead of every `lab-*` guest less an ignore list; New Dawn's `lab-th-*` and Altered Universe's `lab-altered-*` and the hooks test's `lab-hookfix-*` added to the ignores, in labkit and `win11-dev.sh`.
