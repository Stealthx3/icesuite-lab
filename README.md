# icesuite-lab

IceSuite's virtual lab, as an [icesuite-devkit](https://github.com/Stealthx3/icesuite-devkit) plug-in:

- **Base images** for each kind of project (Rust library, Qt app, Kotlin app, .NET plug-in, web stack), each built from a script into a dated libvirt volume.
- **The Windows 11 development guest**: UEFI, Secure Boot and a TPM 2.0, installed unattended, with MSVC, Qt 6, a JDK and Gradle, Rust's MSVC target and .NET, driven from the Linux host over SSH.
- **Shared test servers**: Jellyfin 12.x and 10.11 (RomM and Grimmory next) in one server guest per host, with port checks, remapping and one address map.
- **Lab audit**: the guest cap, paused guests, disks outside the lab pool and pool space, for the suite's workspace audit.
- Coming in 1.0: the virtual hardware kit (displays, audio sinks and controllers as data), the IceSuite QEMU package, the QA crawler and the library harness. See [docs/PLAN.md](docs/PLAN.md).

## Use

List it in a project's `.icesuite.json` → `plugins`, then:

```sh
icesuite labkit server up jellyfin@12      # start (or reuse) the server guest and the server
icesuite labkit server url jellyfin@12     # its address, after any port remapping
icesuite labkit image build rust           # build the Rust base image
icesuite labkit win build                  # the Windows 11 development guest
icesuite labkit guests                     # lab findings for the audit
```

`labkit` becomes `icesuite lab …` once devkit forwards its `lab` subcommands to plug-ins.

## Licence

MIT ([LICENSE](LICENSE)), except the QEMU device folder [`qemu/`](qemu/), which is GPL-2.0-or-later as QEMU requires.
