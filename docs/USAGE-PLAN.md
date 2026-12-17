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

## Handoff
17 Dec, checkpoint: in main are P0 (gate waiting for the owner), WS1 (gate waiting), the server guest (Jellyfin
12.4/10.11, RomM, Grimmory), P1.1 (48 audio profiles, `kit/check.py`) and `image smoke`; KIND validation in PR #7.
Next, in a fresh session, on a new branch from main: P1.1b — display EDIDs under `profiles/display/` (sources:
IceFin Player's headless HDR display tests, read only; every EDID must pass `edid-decode --check`, run in a guest)
and controller HID descriptors under `profiles/input/` (five pad families from IceFin's uhid pad script), both added
to `kit/check.py`; then 1.2 `hw attach/detach/list` and 1.3 the QEMU Debian package. All guests off.
Lab commands need `SSH_AUTH_SOCK=`. A PR reported ready counts as merged: later changes go on a new branch.
