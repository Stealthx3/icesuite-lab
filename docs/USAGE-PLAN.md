# Usage Plan — icesuite-lab
_Standard: TOKEN-USAGE-OPTIMIZATION-STANDARD v1.3 · Created 2026-12-17_
_Plan: Claude Max · weekly reset Wednesday ~21:00 Pacific · project share per IceSuite/SUITE-USAGE-PLAN.md_

## Routing (A)
Project default effort (`.claude/settings.json` → `effortLevel`): medium
| Task type | Tier | Effort | Why |
|---|---|---|---|
| Planning, phase gates, standard drafts, reviews | opus | high | hard to reverse; other sessions build on them |
| Scripts and features to the plan (images, servers, kit, Windows) | opus | medium | executing planned work |
| Image builds, `win check`, tests, PII scans | haiku | low | mechanical, conclusion only |
| Lookups in harvested sources (IceFin Player, AudioCaps) | haiku | low | read-only, conclusion only |

## Agents (B)
| Agent | Model | Effort | Tools | Used for |
|---|---|---|---|---|
| scout | haiku | low | Read, Grep, Glob | find code in this repo and the harvested sources |
| runner | haiku | low | Bash | image builds, `win check`, tests, PII scans in the lab; failures only |

## Tools (C)
| Tool | Path | Scope | Replaces |
|---|---|---|---|
| labkit | bin/labkit.mjs | shared | each project's own server, image and guest-count scripts |
| image smoke | `icesuite labkit image smoke KIND` (images/verify.sh) | shared | booting a fresh guest from a new image and running its smoke check by hand |
| space floor | lib/space.sh | project | checking the lab drive by hand before a build |
| win11-dev | windows/win11-dev.sh | shared | building and driving a Windows guest by hand |
| hw | `icesuite lab hw attach/detach/list` (lib/hw.mjs, kit/hw_guest.py, kit/pad.py) | shared | IceFin's per-test EDID and pad set-up inside its own guests |
Candidates to watch: none

## Pacing (D)
One session per 5-hour window (§6.1); no back-to-back L sessions; long builds run in the background.
| Session | Covers | Size | Checkpoint |
|---|---|---|---|
| 1 (17 Dec) | Scaffold, server guest, Rust image, Windows guest | L | PRs #1, #2 |
| 2 (17 Dec) | Qt, Kotlin, .NET and web images; AudioCaps rebuild gate; RomM, Grimmory | M | PR #4 |
| 3 | Scenarios (`hw play`) | M | P2 gate evidence |
| 4 | Kit profiles and the QEMU package | L (opus) | P1 gate evidence |
| 3 (17 Dec, done) | P1.1b–1.3, 0.8 hw image, 2.5 layers 1–3 (`hw play`, 3 scenarios), layer 3 (`hw av`, `hw sinks`), IR remote, 4K TV | L (opus) | PRs #8–#15 |
| 5 | 1.4 gate write-up (after IceFin's run); 2.5's Deck speakers and desk headphones; then Phase 3 | M | P1 gate to the owner |

## Context (E)
- Never read by default: `docs/standards/*` (read the section needed), `qemu/COPYING`, build and install logs, ISO and disk images.
- On-demand docs: `docs/LAB.md`, `docs/ORIGINS.md`, the binding plan `plan/components/lab.md` in the planning folder.
- CLAUDE.md line budget: 60

## Log
- 2026-12-17 — created; default effort medium; no slides this session.
- 2026-12-17 — new tool: `image smoke` (images/verify.sh), after the boot-and-smoke check was done by hand once; used for all five images.
- 2026-12-17 — P1.1b (session 4 start): opus/medium; no slides; tool candidates none (`kit/check.py` already covers the new profiles).
- 2026-12-17 — 1.2: opus/medium; no slides; new shared tool `hw` (the kit's own deliverable).
- 2026-12-17 — 1.3: opus/medium; no slides; the QEMU build runs in the background in its own short-lived guest.
- 2026-12-17 — 2.5 (layers 1–2): opus/medium; no slides; tool candidates none.
- 2026-12-17 — 1.4 sink half and 2.5 layer 3: opus/medium; no slides; tool candidates none.
- 2026-12-17 — IR remote and 4K TV: opus/medium; no slides; tool candidates none.
- 2026-12-17 — checkpoint at about 47% context, 32% weekly: handoff below; no slides this session.

## Handoff
17 Dec, checkpoint (session 3, at about 47% context): merged in main, #8–#15: display and controller profiles
(P1.1b), `hw attach/detach/list` (1.2), the QEMU package (1.3, installed on the host by the owner), the `hw` base
image (0.8), `hw play` with the living-room, Deck and desk scenarios, the layer-3 guest `lab-icesuite-lab-av`
(`hw av`, a plain QEMU process: libvirt's AppArmor won't run /opt/icesuite-qemu), `hw sinks` (47/47), the IR
remote (rc-loopback) and a 4K HDR TV. The living room passes in full on the av guest.

Next, in a fresh session, each on a new branch from main:
1. **1.4 gate**: when IceFin Player's session reports its run of Icefin's Virtual AV rows on `lab-icesuite-lab-av`
   (QMP socket and captures in `~/.local/state/icesuite-lab/av/`), finish `docs/gates/P1.md` with its results
   against IceFin's current ones, and put the gate to the coordinating session (the verdict is the owner's).
2. **2.5's last two devices**: the Deck's speakers and the desk's headphones. Both are analog or USB audio, which
   libvirt can't hot-plug: a new profile kind (say `audio/analog/`, a stock HDA output codec, and a USB headset on
   QEMU's usb-audio, UAC1) attached by changing the guest's definition (from the next boot) or on the av guest's
   QEMU command line, with `audio` expectations by ALSA card name. Then tick 2.5; its gate (2.6) needs IceFin's
   lab matrix against the shared server guest.
All guests off. Lab commands need `SSH_AUTH_SOCK=`. Run the plug-in as `node bin/labkit.mjs …` from the checkout,
or through devkit with `ICESUITE_PLUGIN_PATH=<checkout>`. A PR reported ready counts as merged.
