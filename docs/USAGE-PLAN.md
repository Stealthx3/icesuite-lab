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

## Handoff
17 Dec, evening: P0 gate passed (five 14 GiB images verified; AudioCaps on the rust image: PASS), WS1 gate passed,
server guest with Jellyfin 12.4/10.11, RomM 5.5.2 and Grimmory v3.6.0 (reboot-safe). Both gates wait for the owner.
All guests off. Next: P1 (kit profiles from IceFin Player's avsim, the QEMU package), then scenarios (2.5).
Lab commands need `SSH_AUTH_SOCK=` while the host's agent refuses to sign.
