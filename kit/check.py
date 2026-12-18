#!/usr/bin/env python3
"""check.py — the kit's conformity check (lab plan, Testing → Profile checks). Python 3 stdlib only.

  kit/check.py            check every profile under profiles/; exit 1 on any failure

Audio (HDMI): the profile builds an ELD (kit/eld.py), the ELD parses back to the same short audio descriptors
and speaker allocation, "expect" names the four passthrough codecs, and for public profiles it equals the rule
in kit/edid_profiles.py (expect_for). Audio (USB): the fields a UAC device profile needs, and for UAC1 (QEMU's
usb-audio) the ALSA names the guest must show. Audio (analog): a stock QEMU HDA codec, PCM only, its ALSA names.
Every profile has a
description and names its source; every public one is listed in its SOURCES.md.
Display: the stored EDID equals what kit/edid.py builds from the profile's spec, every block's checksum holds,
`edid-decode --check` passes with no warnings, and an HDR display (and only one) has the HDR static metadata block.
Input: a uhid pad's HID report descriptor parses (kit/hid.py) to a game pad with exactly the reports the profile
lists; a uinput pad has the standard buttons and axes; each names the family a player should call it.
An IR remote (transport ir): a protocol ir-ctl can send and KEY_* names on distinct scancodes.

  kit/check.py [--edid-decode auto|required|off]   auto (default) skips edid-decode when it is not installed;
                                                    CI and the lab use required
"""
import json, os, shutil, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "profiles")
sys.path.insert(0, HERE)
import edid, eld, edid_profiles, hid  # noqa: E402

CODECS = {v: k for k, v in eld.CODING.items()}
RATES = {v: k for k, v in eld.RATES.items()}
FOUR = {"ac3", "eac3", "dts", "truehd"}


def parse_eld(data):
    """ELD v2 bytes -> (monitor name, speakers, [sads]) — the inverse of eld.build, written from the HDA spec."""
    assert data[0] >> 3 == 2, "ELD_Ver is not 2"
    body = data[4:4 + data[2] * 4]
    mnl, sad_count = body[0] & 0x1f, body[1] >> 4
    name = body[16:16 + mnl].decode("ascii")
    sads, off = [], 16 + mnl
    for _ in range(sad_count):
        b0, b1, _b2 = body[off:off + 3]
        sads.append({"codec": CODECS[(b0 >> 3) & 0x0f], "channels": (b0 & 7) + 1,
                     "rates": sorted(RATES[i] for i in range(7) if b1 >> i & 1)})
        off += 3
    return name, body[3] & 0x7f, sads


def norm(sads):
    return sorted((s["codec"], int(s["channels"]), tuple(sorted(s["rates"]))) for s in sads)


def check_hdmi(path, p, public, sources):
    errs = []
    data = eld.build(p)
    if not p.get("eld_valid", True):
        return [] if data == b"" else ["standby profile built a non-empty ELD"]
    name, spk, sads = parse_eld(data)
    if name != p["monitor_name"]:
        errs.append(f"monitor name {name!r} != {p['monitor_name']!r}")
    if spk != int(str(p.get("speakers", "0x7f")), 0) & 0x7f:
        errs.append("speaker allocation does not round-trip")
    if norm(sads) != norm(p["sads"]):
        errs.append("short audio descriptors do not round-trip")
    if set(p.get("expect", {})) != FOUR:
        errs.append(f"expect must name exactly {sorted(FOUR)}")
    elif public and p["expect"] != edid_profiles.expect_for(p["sads"]):
        errs.append(f"expect {p['expect']} differs from the rule {edid_profiles.expect_for(p['sads'])}")
    if public and p.get("source") not in sources:
        errs.append("not listed in SOURCES.md")
    return errs


def check_usb(p):
    errs = []
    for k in ("uac", "channels", "rates", "bits", "expect"):
        if k not in p:
            errs.append(f"missing {k}")
    if p.get("expect") and any(v != "pcm" for v in p["expect"].values()):
        errs.append("a USB DAC takes PCM only: every expect must be pcm")
    if p.get("uac") == 1:   # presented by QEMU's usb-audio on the av guest: found there by its ALSA names
        errs += check_alsa(p, ("driver", "name"))
        if p.get("device") != "usb-audio":
            errs.append("a UAC1 device is QEMU's usb-audio (device: usb-audio)")
    return errs


ANALOG_CODECS = {"hda-output", "hda-duplex", "hda-micro"}


def check_alsa(p, keys):
    a = p.get("alsa")
    if not isinstance(a, dict) or not a:
        return ["missing alsa (the ALSA card the guest must show)"]
    return [f"alsa is missing {k}" for k in keys if not a.get(k)] + \
        [f"alsa has an unknown key {k}" for k in a if k not in ("driver", "name", "codec", "pin")]


def check_analog(p):
    errs = [f"missing {k}" for k in ("codec", "channels", "expect") if k not in p]
    if p.get("codec") not in ANALOG_CODECS:
        errs.append(f"codec {p.get('codec')} is not a stock QEMU HDA codec ({', '.join(sorted(ANALOG_CODECS))})")
    if p.get("expect") and any(v != "pcm" for v in p["expect"].values()):
        errs.append("an analog output takes PCM only: every expect must be pcm")
    return errs + check_alsa(p, ("driver", "codec"))


EDID_DECODE = "auto"
FAMILIES = {"xbox", "playstation", "nintendo"}
PAD_KEYS = {"BTN_A", "BTN_B", "BTN_X", "BTN_Y", "BTN_TL", "BTN_TR", "BTN_SELECT", "BTN_START", "BTN_MODE",
            "BTN_THUMBL", "BTN_THUMBR"}
PAD_ABS = {"ABS_X", "ABS_Y", "ABS_RX", "ABS_RY", "ABS_Z", "ABS_RZ", "ABS_HAT0X", "ABS_HAT0Y"}


def edid_decode(data):
    """edid-decode --check on the bytes: [] when it passes with no warnings, else its failure and warning lines."""
    with tempfile.NamedTemporaryFile(suffix=".bin") as f:
        f.write(data)
        f.flush()
        r = subprocess.run(["edid-decode", "--check", f.name], capture_output=True, text=True)
    out = r.stdout + r.stderr
    bad, section = [], False
    for ln in out.splitlines():
        if ln.startswith(("Failures:", "Warnings:")):
            section = ln[:-1]
        elif ln.startswith("EDID conformity"):
            section = False
        elif section and ln.startswith("  "):
            bad.append(f"{section[:-1].lower()}: {ln.strip()}")
    if (r.returncode or "EDID conformity: PASS" not in out) and not bad:
        bad = [f"edid-decode exit {r.returncode}, no PASS"]
    return bad, out


def check_display(p):
    errs = []
    data = bytes.fromhex(p["edid"])
    if data != edid.build(p["spec"]):
        errs.append("edid differs from what kit/edid.py builds from spec (run kit/edid.py write)")
    if len(data) % 128 or data[:8] != bytes.fromhex("00ffffffffffff00"):
        errs.append("not an EDID (header or length)")
    for i in range(0, len(data), 128):
        if sum(data[i:i + 128]) & 0xFF:
            errs.append(f"block {i // 128} checksum")
    hdr = bool(p["spec"].get("hdr"))
    if p.get("expect", {}).get("display") != ("hdr" if hdr else "sdr"):
        errs.append("expect.display must say hdr exactly when spec has hdr")
    if EDID_DECODE == "required" or (EDID_DECODE == "auto" and shutil.which("edid-decode")):
        bad, out = edid_decode(data)
        errs += [f"edid-decode: {b}" for b in bad]
        if ("HDR Static Metadata Data Block" in out) != hdr:
            errs.append("edid-decode: HDR static metadata block present/absent against spec")
    return errs


IR_PROTOCOLS = {"rc5", "rc6_0", "rc6_mce", "nec", "necx", "nec32", "sony12", "sony15", "sony20", "jvc", "sanyo", "sharp"}


def check_remote(p):
    """An IR remote: a protocol ir-ctl can send and a keymap of KEY_* names to distinct scancodes."""
    errs = []
    if p.get("protocol") not in IR_PROTOCOLS:
        errs.append(f"protocol must be one of {sorted(IR_PROTOCOLS)}")
    km = p.get("keymap") or {}
    if not km:
        errs.append("missing keymap")
    for k, v in km.items():
        if not k.startswith("KEY_"):
            errs.append(f"keymap key {k} is not a KEY_* name")
        try:
            int(v, 16)
        except (TypeError, ValueError):
            errs.append(f"{k}: scancode {v!r} is not hex")
    if len(set(km.values())) != len(km):
        errs.append("two keys share a scancode")
    if p.get("expect", {}).get("family") != "remote":
        errs.append("expect.family must be remote")
    return errs


def check_input(p):
    if p.get("transport") == "ir":
        return [f"missing {k}" for k in ("name",) if not p.get(k)] + check_remote(p)
    errs = [f"missing {k}" for k in ("name", "vendor", "product", "transport") if not p.get(k)]
    for k in ("vendor", "product", "version"):
        v = p.get(k, "")
        if len(v) != 4 or any(c not in "0123456789abcdef" for c in v):
            errs.append(f"{k} must be four lower-case hex digits")
    if p.get("expect", {}).get("family") not in FAMILIES:
        errs.append(f"expect.family must be one of {sorted(FAMILIES)}")
    if p.get("transport") == "uhid":
        page, usage, reports = hid.parse(bytes.fromhex(p["hid"]["rdesc"]))
        if (page, usage) not in ((0x01, 0x04), (0x01, 0x05)):
            errs.append(f"top-level usage {page:#x}/{usage:#x} is not a joystick or game pad")
        listed = {(r["kind"], int(r["id"], 16)): r["bytes"] for r in p["hid"]["reports"]}
        if listed != reports:
            errs.append(f"reports in the descriptor {sorted(reports.items())} differ from the profile's list")
    elif p.get("transport") == "uinput":
        ev = p.get("evdev", {})
        if not PAD_KEYS <= set(ev.get("keys", [])):
            errs.append(f"missing buttons {sorted(PAD_KEYS - set(ev.get('keys', [])))}")
        ax = ev.get("abs", {})
        if set(ax) != PAD_ABS:
            errs.append(f"axes must be {sorted(PAD_ABS)}")
        errs += [f"{a}: min >= max" for a, r in ax.items() if r[0] >= r[1]]
    else:
        errs.append("transport must be uhid or uinput")
    return errs


def main():
    global EDID_DECODE
    if "--edid-decode" in sys.argv:
        EDID_DECODE = sys.argv[sys.argv.index("--edid-decode") + 1]
        if EDID_DECODE not in ("auto", "required", "off"):
            print("check: --edid-decode auto|required|off")
            return 2
    if EDID_DECODE == "required" and not shutil.which("edid-decode"):
        print("check: edid-decode is required and not installed")
        return 1
    fails, n = 0, 0
    for dirpath, _dirs, files in sorted(os.walk(ROOT)):
        sources = open(os.path.join(dirpath, "SOURCES.md")).read() if "SOURCES.md" in files else ""
        for fn in sorted(f for f in files if f.endswith(".json")):
            path = os.path.join(dirpath, fn); rel = os.path.relpath(path, ROOT); n += 1
            try:
                p = json.load(open(path))
                errs = [f"missing {k}" for k in ("description", "source") if not p.get(k)]
                if os.sep + "audio" + os.sep + "hdmi" in path:
                    p.setdefault("name", fn[:-5])
                    errs += check_hdmi(path, p, os.path.basename(dirpath) == "public", sources)
                elif os.sep + "audio" + os.sep + "usb" in path:
                    errs += check_usb(p)
                elif os.sep + "audio" + os.sep + "analog" in path:
                    errs += check_analog(p)
                elif os.sep + "display" + os.sep in path:
                    errs += check_display(p)
                elif os.sep + "input" + os.sep in path:
                    errs += check_input(p)
            except Exception as e:  # noqa: BLE001 — a profile that can't be read is a failure, not a crash
                errs = [f"{type(e).__name__}: {e}"]
            for e in errs:
                print(f"FAIL {rel}: {e}")
            fails += bool(errs)
    print(f"check: {n} profiles, {fails} failing")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
