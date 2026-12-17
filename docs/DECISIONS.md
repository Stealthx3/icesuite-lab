# Decision & action log

User decisions and actions on this project, oldest first. Maintained by Claude per REPO-STRUCTURE-STANDARD;
add entries with `icesuite repo-check log <kind> "<text>" --why "<reason>"`. Entries marked _(by claude)_ are
reversible choices made on Claude's recommendation, with the owner's veto open (owner, 16 Dec).

- **2026-11-28** · approval · Approved the eight foundational projects, one repository each, icesuite-lab among them
- **2026-11-28** · decision · Public. Tooling, profiles and scenarios under MIT; the QEMU device folder under GPL-2.0-or-later, as QEMU requires
- **2026-11-28** · decision · The custom QEMU is a Debian package built in a clean lab guest, installed into `/opt/icesuite-qemu` beside the system QEMU, removed with one command; each later host installs the same package
- **2026-11-28** · decision · The commands ship as a plug-in package adding `icesuite lab …` subcommands to devkit's command, pinned in `.icesuite.json`
- **2026-11-28** · decision · One test-server guest per host, shared by every project on it, with port checks and remapping
- **2026-11-28** · decision · Lab capacity from both hosted runners and a second host (from week 4); eARC, ARC and a UAC2 DAC become kit profiles; no real-hardware sandbox check gates any 1.0
- **2026-11-28** · approval · Create `Stealthx3/icesuite-lab` (SITTING-QUEUE item 8)
- **2026-12-17** · decision · Use a Windows 11 VM for development: build the IceSuite Windows 11 development guest now (WS1) — _why:_ owner, 17 Dec ("Use a windows 11 VM for development"), relayed by the coordinating session
- **2026-12-17** · decision · The 3-guest cap counts IceSuite guests only, on both qemu:///system and qemu:///session, lab-ti-* excluded, argosy-lab-* included — _why:_ owner, 17 Dec ("IceSuite only")
- **2026-12-17** · action · Repository created as `Stealthx3/icesuite-lab`, public, root commit by the public identity
- **2026-12-17** · decision · The Windows guest runs unactivated (Microsoft's generic Pro installation key) instead of the evaluation image; the evaluation image stays an option for the owner _(by claude)_ — _why:_ no expiry or rebuild every 90 days; reversible by rebuilding from the evaluation ISO
- **2026-12-17** · decision · The Windows guest installs from the official Windows 11 25H2 ISO already in the host's install-media pool, read only, instead of downloading a second copy _(by claude)_ — _why:_ same image, no 7 GB download; the guest never touches another project's Windows guests
- **2026-12-17** · decision · Until devkit forwards `icesuite lab <sub>` to a plug-in, this plug-in's commands are `icesuite labkit …` _(by claude)_ — _why:_ devkit's built-in `lab` command wins over a plug-in command of the same name; request sent to devkit through the coordinating session
- **2026-12-17** · decision · Base images are new versioned volumes `icesuite-img-<kind>-<date>.qcow2`, flattened from a build guest; lab-base-* volumes are only read _(by claude)_ — _why:_ the lab plan's "never write to a lab-base-* volume"; a dated name lets a project pin an image and a rebuild never changes a pinned one
- **2026-12-17** · decision · Phases re-dated (docs/PLAN.md, replanned 17 Dec): servers, the Rust image and the audit pieces first; P4 moves from 20 Dec to 17 Jan _(by claude)_ — _why:_ the session started two weeks late; the coordinating session confirms the dates
- **2026-12-17** · approval · lab-kyber-main's disk deleted to free the lab pool's drive — _why:_ owner's yes, relayed by the coordinating session
- **2026-12-17** · decision · Every guest build refuses to leave the lab pool's drive under 40 GB free; the Windows guest's disk is capped at 80 GB thin, with discard — _why:_ coordinating session, 17 Dec, after the drive filled
- **2026-12-17** · decision · The Rust image is registered on this machine as base `rust` (machine.json lab.bases and machine.env LAB_BASES) _(by claude)_ — _why:_ how a project's lab.env picks it (LAB_BASE=rust); reversible by removing the entry
- **2026-12-17** · decision · Base images have a 14 GiB virtual size (built with LAB_DISK_GB=14); a project guest on one needs LAB_DISK_GB of 14 or more, and cloud-init grows the disk on first boot _(by claude)_ — _why:_ the first images were 40 GiB and could not back AudioCaps' 30 GiB guest (an overlay may not be smaller than its base); the five were deleted (none in use) and rebuilt
- **2026-12-17** · decision · InputCaps stays on lab-base-debian13 with Debian's generic kernel instead of the rust image — _why:_ InputCaps' own choice, left to it by the coordinating session; a generic-kernel hardware-test variant of the rust image is a later option (docs/PLAN.md)
- **2026-12-17** · decision · Test servers RomM 5.5.2 and Grimmory v3.6.0 (upstream releases), each as a podman pod with its own MariaDB 11.8.9; seeds generated in the guest (test cartridges without any boot logo, EPUBs with generated text); database passwords generated in the guest only _(by claude)_ — _why:_ the lab plan's server list; generated seeds keep copyrighted content out; pinned tags, bumped deliberately
- **2026-12-17** · decision · Kit profiles live as data under `profiles/audio/{hdmi,usb}` (display and input next); the public sinks keep the linuxhw collection's CC BY 4.0 attribution in their SOURCES.md, and every profile names its source _(by claude)_ — _why:_ the lab plan's "profiles as data" and "every profile names its public source"
- **2026-12-17** · decision · The UAC2 DAC profile is data only until a device can present it: QEMU's usb-audio is USB Audio Class 1, so simulating UAC2 needs layer 3 or the device guest _(by claude)_ — _why:_ honest about what the kit can show; the profile already fixes what a player should do (PCM only)

