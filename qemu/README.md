# qemu/

The IceSuite QEMU (kit layer 3): upstream QEMU with the lab's own devices, built as a Debian package that installs
under `/opt/icesuite-qemu`, beside the system QEMU and never over it.

| File | What |
| --- | --- |
| `hda-hdmi-sink.c` | A virtual HDMI TV or AV receiver: an HDA codec Linux binds as Generic HDMI, reporting a profile's ELD and capturing every stream (from IceFin Player's Virtual AV tier) |
| `build-deb.sh` | Builds `icesuite-qemu_<ver>+icesuite<rev>_amd64.deb` inside a clean lab guest: QEMU pinned by version and checksum, plus the devices |
| `check.sh` | Is it installed and working: version, the device, the system QEMU untouched, a paused machine with the sink |

Commands: `icesuite lab qemu build`, `qemu install [DEB]`, `qemu remove`, `qemu check`, `qemu status`
(devkit needs `ICESUITE_PLUGIN_PATH` set to the checkout to find them; `node bin/labkit.mjs qemu …` from the
checkout always works, see docs/LAB.md, "Running them").

On a host, installing and removing need sudo. Without the commands, directly:

```sh
sudo apt-get install -y --reinstall ~/.local/state/icesuite-lab/qemu/icesuite-qemu_*.deb   # install
bash qemu/check.sh                                                                         # check
sudo apt-get remove -y icesuite-qemu                                                       # remove
```
The package carries its corresponding source note, the device source and this build script in
`/opt/icesuite-qemu/share/doc/icesuite-qemu/`.

Everything in this folder is licensed **GPL-2.0-or-later**, as QEMU requires (see `COPYING`); the rest of
the repository is MIT.
