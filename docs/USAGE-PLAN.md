# Usage Plan — icesuite-lab
_Standard: TOKEN-USAGE-OPTIMIZATION-STANDARD v1.3 · Created 2026-12-17_
_Plan: Claude Max · weekly reset Wednesday ~21:00 Pacific · project share per IceSuite/SUITE-USAGE-PLAN.md_

## Routing (A)
Project default effort: medium
| Task type | Tier | Effort | Why |
|---|---|---|---|
| Planning, reviews, gates, standard drafts | opus | high | hard to reverse; other sessions build on them |
| Scripts and features to the plan | opus | medium | executing planned work |
| Image builds, test runs, PII scans | haiku | low | mechanical, conclusion only |

## Agents (B)
| Agent | Model | Effort | Tools | Used for |
|---|---|---|---|---|
| runner | haiku | low | Bash | image builds and `win check` in the lab; failures only |

## Tools (C)
| Tool | Path | Scope | Replaces |
|---|---|---|---|
| labkit | bin/labkit.mjs | shared | each project's own server, image and guest-count scripts |
Candidates to watch: none

## Pacing (D)
§6.1: one L or two S/M sessions per 5-hour window; checkpoint (handoff note in `docs/handoff/`, then stop) at 80% of a window or 75% of the week.

## Slides
| Date | From → to | Why |
|---|---|---|
