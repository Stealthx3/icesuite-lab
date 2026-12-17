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
| `kit/eld.py`, `kit/edid_profiles.py` | IceFin Player `tests/icefin/avsim/` (51ae2c83) | Profile folders moved to `profiles/audio/hdmi/` (and `public/`); header notes |

