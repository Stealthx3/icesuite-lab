# Kit profiles

Devices as data (lab plan, *The virtual hardware kit*). Each profile is one JSON file with a `description`, the
`source` it came from, and what a correct player should do with it (`expect`).

| Folder | Holds | Check |
| --- | --- | --- |
| `audio/hdmi/` | HDMI audio sinks as ELD inputs (short audio descriptors, speakers, name): IceFin Player's five hand-made sinks, eARC and ARC | builds and round-trips an ELD (`kit/eld.py`) |
| `audio/hdmi/public/` | 40 sinks from real TVs and receivers (linuxhw EDID collection, CC BY 4.0, see SOURCES.md) | as above, and `expect` follows the rule in `kit/edid_profiles.py` |
| `audio/usb/` | USB audio devices: a UAC2 DAC (data only: QEMU presents UAC1) and the desk's USB headphones (`usb-headset`, UAC1, QEMU's usb-audio hot-plugged on the av guest) | required fields; PCM only; UAC1 names its ALSA card |
| `audio/analog/` | Analog outputs: the Deck's built-in speakers (`deck-speakers`, QEMU's hda-micro codec, whose output pin is a speaker, on the av guest's command line) | a stock QEMU HDA codec; PCM only; the ALSA card's driver, codec and pin |
| `display/` | Displays as EDIDs: the HDR (PQ, BT.2020) and SDR 1080p displays of IceFin Player's headless HDR tests, a 4K HDR TV (HDMI 2.0) and a handheld's 1280x800 panel (EDID 1.4, eDP) for the scenarios; each EDID is built from the profile's `spec` by `kit/edid.py` | stored EDID = rebuilt EDID, checksums, `edid-decode --check` with no warnings, HDR block present exactly for HDR |
| `input/` | An IR remote (`remote-mce`: RC-6 MCE scancodes from the kernel's keymap, sent through rc-loopback) and the five pad families of IceFin Player's virtual pads: DualSense and Switch Pro as HID report descriptors (uhid), Xbox Series, 8BitDo Pro 2 and the Steam Virtual Gamepad as evdev devices (uinput, as xpad and Steam make them) | descriptor parses to a game pad with exactly the listed reports (`kit/hid.py`); standard buttons and axes; a family |

Run `python3 kit/check.py` (CI runs it on every pull request with `--edid-decode required`; without edid-decode
installed it skips that step, so run it in a lab guest: `icesuite lab run 'python3 kit/check.py --edid-decode required'`).
