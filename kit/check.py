#!/usr/bin/env python3
"""check.py — the kit's conformity check (lab plan, Testing → Profile checks). Python 3 stdlib only.

  kit/check.py            check every profile under profiles/; exit 1 on any failure

Audio (HDMI): the profile builds an ELD (kit/eld.py), the ELD parses back to the same short audio descriptors
and speaker allocation, "expect" names the four passthrough codecs, and for public profiles it equals the rule
in kit/edid_profiles.py (expect_for). Audio (USB): the fields a UAC device profile needs. Every profile has a
description and names its source; every public one is listed in its SOURCES.md.
Display EDIDs (edid-decode --check) and HID descriptors join when those profiles arrive (PLAN 1.1).
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..", "profiles")
sys.path.insert(0, HERE)
import eld, edid_profiles  # noqa: E402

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
    return errs


def main():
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
            except Exception as e:  # noqa: BLE001 — a profile that can't be read is a failure, not a crash
                errs = [f"{type(e).__name__}: {e}"]
            for e in errs:
                print(f"FAIL {rel}: {e}")
            fails += bool(errs)
    print(f"check: {n} profiles, {fails} failing")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
