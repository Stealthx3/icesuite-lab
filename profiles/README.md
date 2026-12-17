# Kit profiles

Devices as data (lab plan, *The virtual hardware kit*). Each profile is one JSON file with a `description`, the
`source` it came from, and what a correct player should do with it (`expect`).

| Folder | Holds | Check |
| --- | --- | --- |
| `audio/hdmi/` | HDMI audio sinks as ELD inputs (short audio descriptors, speakers, name): IceFin Player's five hand-made sinks, eARC and ARC | builds and round-trips an ELD (`kit/eld.py`) |
| `audio/hdmi/public/` | 40 sinks from real TVs and receivers (linuxhw EDID collection, CC BY 4.0, see SOURCES.md) | as above, and `expect` follows the rule in `kit/edid_profiles.py` |
| `audio/usb/` | USB audio devices (UAC2 DAC) | required fields; PCM only |
| `display/`, `input/` | Displays (EDIDs) and controllers (HID descriptors): next (PLAN 1.1b) | `edid-decode --check`; descriptor parse |

Run `python3 kit/check.py` (CI runs it on every pull request).
