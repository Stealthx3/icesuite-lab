# CLAUDE.md — icesuite-lab

Where every IceSuite project is built and tested: base images, the Windows development guest, the shared
test servers, the virtual hardware kit, the IceSuite QEMU, the QA crawler and the library harness, as an
icesuite-devkit plug-in. Read this file, `docs/DECISIONS.md`, `docs/PLAN.md` and `docs/LAB.md` before
changing anything. The binding plan is `plan/components/lab.md` in the IceSuite planning folder.

## Standards in force

These ai-assets standards apply, vendored under `docs/standards/`:

- `docs/standards/VM-LAB-STANDARD.md` (v1.4)
- `docs/standards/PII-REDACTION-STANDARD.md` (v1)
- `docs/standards/REPO-STRUCTURE-STANDARD.md` (v1.1)
- `docs/standards/TOKEN-USAGE-OPTIMIZATION-STANDARD.md` (v1.3): routing and agents in `docs/USAGE-PLAN.md`
- `docs/standards/PROGRESS-BAR-STANDARD.md` (v1.1)

## Rules

- **No dependencies.** Node 22+ built-in modules; shell scripts are bash; guest-side scripts may use what the guest installs.
- **Lab.** Build and test only in lab guests (`icesuite lab`, `icesuite labkit`). Disks in the `VMDisks` pool, never `default`.
  At most 3 IceSuite guests at once (both URIs; counted by IceSuite names only; lab-ti-*, lab-jobs-*, lab-tick-tock-*, lab-th-*, lab-altered-* and lab-hookfix-* are not counted). Shut guests down after each work unit.
- **Never touch** libvirt domains, networks, pools or volumes this project didn't create; never write to a `lab-base-*` volume;
  never touch another project's Windows guests (`lab-ti-tape-win*`). Copy and compare other projects' files, never move them.
- **Nothing machine-specific or personal** in the repository: placeholders in docs, `icesuite pii scan` before every push.
  Generated secrets (the Windows lab password) live only in `~/.local/state/icesuite-lab/`.
- **Git.** Branch `<type>/<kebab-case>`, Conventional Commits, never push to `main`; every change through a PR the
  coordinating session reviews. Identity: Stealthx3 with the GitHub no-reply address. Tags and releases are the owner's.
- **Licences.** MIT, except `qemu/` (GPL-2.0-or-later).
