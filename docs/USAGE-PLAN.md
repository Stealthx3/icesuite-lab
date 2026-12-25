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
| matrix | `icesuite lab matrix` (lib/matrix.mjs, lab-matrix.json) | shared | each project's own lab-matrix script |
| harness | `icesuite lab harness DIR` (harness/PROJECT.json) | shared | running a library's gates in a fresh guest by hand |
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
- 2026-12-17 — P1 gate write-up after IceFin's run (198/198), in session 3 (under 50% context).
- 2026-12-17 — 2.5's last two devices (Deck speakers, desk headphones): opus/medium; no slides; tool candidates none.
- 2026-12-17 — 3.1 crawler (RomM target): opus/medium; no slides; one read-only scout for IceFin's walker; tool candidates none (the crawler is itself the tool).
- 2026-12-17 — session 6: 3.1 app targets and pads (#21, #22), 3.2 matrix and harness: opus/medium; no slides; two haiku scouts (IceFin's launch and sign-in; AudioCaps' gates and IceFin's lab-matrix.py); new shared tools matrix and harness.

## Handoff
17 Dec, checkpoint (session 6, at about 60% context). Open PRs (reported to the coordinator):
- **#21** walk app targets (sign-in steps, `--cdp` start from the app's page, menus, `jellyfin` and `icefin` targets).
- **#22** the pad walk (stacked on #21: merge main into it once #21 lands). The shared server guest now boots the generic kernel (`server kernel`).
- **3.2** matrix and harness (`feat/harness-matrix`): see its PR.

Next:
1. **3.1, IceFin**: walk `walk/targets/icefin.json --cdp PORT` beside IceFin Player in its guest (recipe in
   docs/LAB.md; by IceFin's session or with the coordinator's word), mouse, keys and `--input pad` (SDL). Judge RomM's
   and Jellyfin's findings into `walk/judged.json` with the owner's or IceRom's QA session's word.
2. **3.3 gate**: the crawler walks IceFin Player and IceRom's web UI to completion; AudioCaps' gates through the
   harness (build gates now; the capture-guest gates need emulated sound cards: a harness profile on the hw image
   with the kit's layer-3 audio).
3. **Windows guest**: stays as built from the Windows 11 25H2 ISO in the `iso` pool (owner, 24 Dec); no evaluation rebuild.
All guests off. Lab commands need `SSH_AUTH_SOCK=`. Run the plug-in as `node bin/labkit.mjs …` from the checkout
with `ICESUITE_DEVKIT=<devkit checkout>`. A PR reported ready counts as merged.
