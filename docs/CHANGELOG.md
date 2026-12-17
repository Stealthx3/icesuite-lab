# Changelog

## Unreleased

- Scaffold: devkit 1.1.0 plug-in (`icesuite labkit`), VM Lab Standard v1.4, decision log, replanned PLAN.
- Base images: build scripts for the Rust, Qt, Kotlin, .NET and web images, flattened into dated volumes.
- Servers: the shared server guest with Jellyfin 12.4 and 10.11, port check and remapping, one address map.
- Windows: the Windows 11 development guest (UEFI, Secure Boot, TPM 2.0, unattended) and its toolchains.
- Built 17 Dec: the server guest (Jellyfin 12.4 :8096, 10.11 :18096), the Rust image, and the Windows 11 guest (WS1 gate passed).
- A 40 GB free-space floor before every build (`lib/space.sh`).
- Audit: `icesuite labkit guests` reports the guest cap, paused guests, disks outside the pool and pool space.
