#!/usr/bin/env python3
"""edid.py — display EDIDs for the kit (PLAN 1.1b), built from a profile's "spec". Python 3 stdlib only.

  edid.py build PROFILE.json [OUT.bin]   the EDID's bytes (to OUT, or a hex dump on stdout)
  edid.py write PROFILE.json             rebuild the profile's "edid" hex from its "spec" (after changing the spec)

For a panel (spec "panel": true) one EDID 1.4 block with the spec's own timing (eDP, no HDMI audio).
Otherwise an EDID 1.3 base block (the HDMI specification requires 1.3) and one CTA-861-G extension: one native mode (a CTA VIC), plain stereo LPCM (an HDMI sink
must take basic audio), the HDMI vendor block, a video capability block and, for an HDR display, the colorimetry
and HDR static metadata blocks. The manufacturer is LNX, the ID the Linux kernel's own built-in EDIDs use; the
kit's displays are not a vendor's product. kit/check.py rebuilds every profile's EDID from its spec, compares it
with the stored bytes and runs `edid-decode --check` on it.
"""
import json, math, sys

# CTA-861 VICs the kit uses: (h active, h front, h sync, h back, v active, v front, v sync, v back, pixel kHz, refresh)
VICS = {
    1: (640, 16, 96, 48, 480, 10, 2, 33, 25175, 60),
    4: (1280, 110, 40, 220, 720, 5, 5, 20, 74250, 60),
    16: (1920, 88, 44, 148, 1080, 4, 5, 36, 148500, 60),
    97: (3840, 176, 88, 296, 2160, 8, 10, 72, 594000, 60),
}
EOTFS = {"sdr": 0x01, "hdr": 0x02, "pq": 0x04, "hlg": 0x08}           # HDR static metadata data block, byte 3
COLORIMETRY = {"xvycc601": 0x01, "xvycc709": 0x02, "sycc601": 0x04, "opycc601": 0x08, "oprgb": 0x10,
               "bt2020cycc": 0x20, "bt2020ycc": 0x40, "bt2020rgb": 0x80}  # colorimetry data block, byte 3


def _pnp(code):
    a, b, c = (ord(ch) - 64 for ch in code)
    return ((a << 10) | (b << 5) | c).to_bytes(2, "big")


def _dtd(vic, size_mm, flags=0x1E):
    ha, hf, hs, hb, va, vf, vs, vb, khz, _hz = vic if isinstance(vic, (list, tuple)) else VICS[vic]
    hbl, vbl, (wmm, hmm) = hf + hs + hb, vf + vs + vb, size_mm
    return bytes([
        (khz // 10) & 0xFF, (khz // 10) >> 8, ha & 0xFF, hbl & 0xFF, ((ha >> 8) << 4) | (hbl >> 8),
        va & 0xFF, vbl & 0xFF, ((va >> 8) << 4) | (vbl >> 8), hf & 0xFF, hs & 0xFF,
        ((vf & 0x0F) << 4) | (vs & 0x0F), ((hf >> 8) << 6) | ((hs >> 8) << 4) | ((vf >> 4) << 2) | (vs >> 4),
        wmm & 0xFF, hmm & 0xFF, ((wmm >> 8) << 4) | (hmm >> 8), 0, 0,
        flags])  # digital separate sync; 0x1E +hsync +vsync (CTA), 0x1A +hsync -vsync (CVT reduced blanking)


def _text(tag, s):
    s = s.encode("ascii")[:13]
    return bytes([0, 0, 0, tag, 0]) + (s + b"\n" + b" " * 12)[:13]


def _range(vics):
    t = [VICS[v] for v in vics]
    hz = [x[9] for x in t]
    khz = [x[8] / (x[0] + x[1] + x[2] + x[3]) for x in t]   # line rate in kHz
    mhz = max(x[8] for x in t) / 1000
    return bytes([0, 0, 0, 0xFD, 0, min(hz) - 1, max(hz) + 1, int(min(khz)) - 1, math.ceil(max(khz)) + 1,
                  math.ceil(mhz / 10), 0x00, 0x0A] + [0x20] * 6)   # GTF default


def _chroma():
    xy = [0.640, 0.330, 0.300, 0.600, 0.150, 0.060, 0.3127, 0.3290]   # sRGB primaries, D65 white
    v = [round(x * 1024) for x in xy]
    rx, ry, gx, gy, bx, by, wx, wy = v
    lo1 = ((rx & 3) << 6) | ((ry & 3) << 4) | ((gx & 3) << 2) | (gy & 3)
    lo2 = ((bx & 3) << 6) | ((by & 3) << 4) | ((wx & 3) << 2) | (wy & 3)
    return bytes([lo1, lo2] + [x >> 2 for x in v])


def _cksum(block):
    return block + bytes([(-sum(block)) & 0xFF])


def nits_code(nits):
    """Max (frame-average) luminance in the HDR static metadata block: 50 * 2^(cv/32) cd/m²."""
    return max(0, min(255, round(32 * math.log2(nits / 50))))


def min_code(min_nits, max_nits):
    """Min luminance: max * (cv/255)^2 / 100 cd/m²."""
    return max(0, min(255, round(255 * math.sqrt(min_nits * 100 / max_nits))))


def base_block(s):
    native = s["vics"][0]
    ha, va = VICS[native][0], VICS[native][4]
    w_cm, h_cm = (x // 10 for x in s["size_mm"])
    b = bytes([0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0]) + _pnp(s.get("manufacturer", "LNX"))
    b += int(s["product"]).to_bytes(2, "little") + bytes(4)     # product code; no serial number
    b += bytes([0, s.get("year", 2026) - 1990, 1, 3])            # year of manufacture; EDID 1.3
    b += bytes([0x80, w_cm, h_cm, 120, 0x0E])                    # digital; size; gamma 2.2; RGB colour, sRGB, preferred timing
    b += _chroma()
    b += bytes([0x20, 0, 0])                                     # established: 640x480@60
    std = [v for v in s["vics"] if v != native and v != 1 and VICS[v][0] * 9 == VICS[v][4] * 16][:8]
    b += b"".join(bytes([VICS[v][0] // 8 - 31, 0xC0 | (VICS[v][9] - 60)]) for v in std)
    b += b"\x01\x01" * (8 - len(std))
    assert ha * 9 == va * 16, "the kit's native modes are 16:9"
    b += _dtd(native, s["size_mm"]) + _range(s["vics"]) + _text(0xFC, s["monitor_name"]) + bytes([0, 0, 0, 0x10] + [0] * 14)
    return _cksum(b + b"\x01")                                    # one extension


def cta_block(s):
    native = s["vics"][0]
    vdb = bytes(s["vics"])   # the native mode is the base block's DTD, counted in byte 3
    blocks = bytes([0x40 | len(vdb)]) + vdb
    blocks += bytes([0x23, 0x09, 0x07, 0x07])                    # audio: LPCM, 2 ch, 32/44.1/48 kHz, 16/20/24 bit
    blocks += bytes([0x83, 0x01, 0x00, 0x00])                    # speakers: FL/FR
    tmds = max(VICS[v][8] for v in s["vics"]) / 1000
    hdmi = bytes([0x03, 0x0C, 0x00, 0x10, 0x00, 0x00, min(68, math.ceil(tmds / 5))])   # HDMI VSDB: OUI, 1.0.0.0, max TMDS (340 MHz at most)
    blocks += bytes([0x60 | len(hdmi)]) + hdmi
    if tmds > 340:   # HDMI 2.0: the HDMI Forum block, with SCDC (needed above 340 Mcsc) and the max TMDS character rate
        hf = bytes([0xD8, 0x5D, 0xC4, 0x01, math.ceil(tmds / 5), 0x80, 0x00])
        blocks += bytes([0x60 | len(hf)]) + hf
    blocks += bytes([0xE2, 0x00, 0x4B])                          # video capability: RGB range selectable; IT underscanned, CE both
    hdr = s.get("hdr")
    if hdr:
        col = 0
        for c in hdr["colorimetry"]:
            col |= COLORIMETRY[c]
        blocks += bytes([0xE3, 0x05, col, 0x00])
        eotf = 0
        for e in hdr["eotfs"]:
            eotf |= EOTFS[e]
        blocks += bytes([0xE6, 0x06, eotf, 0x01, nits_code(hdr["max_nits"]), nits_code(hdr["max_fall_nits"]),
                         min_code(hdr["min_nits"], hdr["max_nits"])])
    b = bytes([0x02, 0x03, 4 + len(blocks), 0xC1]) + blocks   # underscans IT formats; basic audio; one native DTD (the base block's)
    return _cksum(b.ljust(127, b"\0"))


def panel_block(s):
    """A built-in panel (eDP): EDID 1.4, DisplayPort, one detailed timing from spec "timing", no extension."""
    t = s["timing"]
    b = bytes([0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0]) + _pnp(s.get("manufacturer", "LNX"))
    b += int(s["product"]).to_bytes(2, "little") + bytes(4)
    b += bytes([0, s.get("year", 2026) - 1990, 1, 4])            # year of manufacture; EDID 1.4
    # the size in cm rounded up, at least 10: edid-decode calls a panel under 10 cm "dubious"; the DTD keeps the mm
    w_cm, h_cm = (max(10, math.ceil(x / 10)) for x in s["size_mm"])
    b += bytes([0xA5, w_cm, h_cm, 120, 0x06])                    # digital, 8 bpc, DisplayPort; gamma 2.2; sRGB, native preferred
    b += _chroma() + bytes(3) + b"\x01\x01" * 8                  # no established or standard timings
    b += _dtd(t, s["size_mm"], 0x1A) + _text(0xFC, s["monitor_name"]) + bytes([0, 0, 0, 0x10] + [0] * 14) * 2
    return _cksum(b + b"\x00")                                    # no extension


def build(spec):
    if spec.get("panel"):
        return panel_block(spec)
    return base_block(spec) + cta_block(spec)


def main(argv):
    if len(argv) < 2 or argv[0] not in ("build", "write"):
        print(__doc__.strip())
        return 2
    with open(argv[1]) as f:
        p = json.load(f)
    data = build(p["spec"])
    if argv[0] == "write":
        p["edid"] = data.hex()
        with open(argv[1], "w") as f:
            json.dump(p, f, indent=2)
            f.write("\n")
    elif len(argv) > 2:
        with open(argv[2], "wb") as f:
            f.write(data)
    else:
        for i in range(0, len(data), 16):
            print(data[i:i + 16].hex(" "))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
