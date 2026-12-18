# Origins

Where each harvested piece came from. Sources were copied, never moved (IceFin Player's own files move in
the Phase 2b cleanup, through its session). Every source below is the same owner's own code.

| Here | Copied from | Changes |
| --- | --- | --- |
| `servers/jellyfin/setup.py` | IceFin Player `tests/icefin/servers/setup.py` (51ae2c83) | Its folder from `JF_HOME`; server host from `ICESUITE_SERVER_HOST` (IceFin's `ICEFIN_SERVER_HOST` still read); client name `icesuite-lab-setup`; `creds.json` opened with mode 600 from the start |
| `servers/jellyfin/make-media.sh`, `make-hdr-media.sh`, `livetv.py` | IceFin Player `tests/icefin/servers/` (51ae2c83) | None yet (comments still name IceFin's PLAN items) |
| `servers/server.sh` | IceFin Player `tests/icefin/servers/servers.sh` (51ae2c83) | Resolved ports from the host's port plan; containers labelled `icesuite-lab.server`; recreated when a port moves; per-id up/down/reset |
| `servers/servers.json` | IceFin Player `tests/icefin/servers/servers.json` (51ae2c83) | `id` and `kind` per server; both Jellyfin servers want 8096 and are remapped |
| `servers/romm/`, `servers/grimmory/`, `servers/pod.sh`, `servers/setup_apps.py` | New; container settings follow RomM's and Grimmory's own example compose files (read from IceRom's and IceTome's checkouts) | Pods with their own MariaDB; generated seeds; unattended first-run setup |
| `profiles/audio/hdmi/*.json` (5), `profiles/audio/hdmi/public/` (40 + SOURCES.md) | IceFin Player `tests/icefin/avsim/profiles/` (51ae2c83); the public ones derive from the linuxhw EDID collection, CC BY 4.0 (SOURCES.md keeps the attribution) | Data unchanged; the five hand-made ones gained a `source` field. ELD bytes and `expect` identical for all 45 (`kit/compare_icefin.py`, 17 Dec) |
| `profiles/display/*.json` | The displays IceFin Player's headless HDR tests stand in for: `tests/icefin/web/hdr_protocol.py` (Weston headless, `eotf-mode=st2084`/`colorimetry-mode=bt2020rgb` or `sdr`/`default`, 1920x1080) and `gamescope_hdr.py` (`--backend headless -W 1920 -H 1080 [--hdr-enabled]`) (fe850dbb) | Those tests set no EDID: the EDIDs are new, built by `kit/edid.py` (manufacturer LNX); HDR luminance from the HDR10 test film's MaxCLL/MaxFALL |
| `profiles/input/*.json`, `kit/hid.py` (`vendor_rdesc`) | IceFin Player `tests/icefin/web/vpads.py` (fe850dbb): names, IDs, versions, evdev capabilities, report sizes, `_rdesc_vendor_reports` | Data only; the descriptor builder copied unchanged, a parser added |
| `qemu/hda-hdmi-sink.c` | IceFin Player `tests/icefin/avsim/qemu/hda-hdmi-sink.c` (290355f9), GPL-2.0-or-later | None; its own copyright line kept |
| `qemu/build-deb.sh` | IceFin Player `tests/icefin/avsim/qemu/build.sh` (290355f9): QEMU 10.0.6 and its checksum, the meson line, the configure options | A Debian package under `/opt/icesuite-qemu` instead of a home-folder prefix; spice and the tools on (libvirt can run a guest on it); corresponding-source note in the package |
| `profiles/display/deck-panel-800p.json`, `scenarios/*.txt` | New, from the IceSuite master plan's virtual hardware kit table ("the Deck's 1280×800 panel"; Together: Deck mode, living room, desk) | Panel timing from VESA CVT reduced blanking |
| `profiles/input/remote-mce.json` | The Linux kernel's keymap `drivers/media/rc/keymaps/rc-rc6-mce.c` (GPL-2.0), as v4l-utils 1.30.1 ships it (`rc6_mce.toml`) | 15 of its scancodes, as data |
| `profiles/display/hdr-pq-2160p.json` | New: the lab plan's "4K HDR TV", IceFin's HDR display at 2160p | HDMI 2.0 Forum block in `kit/edid.py` |
| `kit/eld.py`, `kit/edid_profiles.py` | IceFin Player `tests/icefin/avsim/` (51ae2c83) | Profile folders moved to `profiles/audio/hdmi/` (and `public/`); header notes |

| `walk/crawl.py`, `walk/cdp.py`, `walk/targets/romm.json` | New, after IceFin Player's QA walker `tests/icefin/web/input_walk.py`, `controller_walk.py` and `cdp.py` (main, 64fdbca8): its ideas (breadth first from the start screen, a fresh load per control, Back must return, controls keyed by their tag path and grouped by kind, a danger list, findings with judged rules), not its code | Generic: no IceFin hooks; screens by URL with route rules; sign-in from a target file; keyboard walk by Tab and Enter with a focus-visibility check; a stdlib websocket client |
