#!/usr/bin/env python3
"""hid.py — controller profiles for the kit (PLAN 1.1b): HID report descriptors and evdev shapes. Stdlib only.

  hid.py parse PROFILE.json     the descriptor's top-level usage and its reports (kind, id, payload bytes)

The five pad families come from IceFin Player's virtual pads (tests/icefin/web/vpads.py, fe850dbb). Two reach the
system over uhid with a HID report descriptor (DualSense, Switch Pro); three are uinput devices shaped like the
xpad driver's, or like Steam's own virtual pad, so their profile is the evdev device (keys and axes), not a HID
descriptor: that is how those pads appear to SDL and to a player.
"""
import json, sys

KINDS = {0x80: "input", 0x90: "output", 0xB0: "feature"}   # main item tags, size bits masked


def vendor_rdesc(inputs, outputs, features):
    """A game pad collection whose reports carry vendor bytes of the real sizes (the drivers read the bytes, not the
    fields): [(report id, payload bytes)] per kind. Copied from vpads.py's _rdesc_vendor_reports (docs/ORIGINS.md)."""
    d = bytes([0x05, 0x01, 0x09, 0x05, 0xA1, 0x01, 0x06, 0x00, 0xFF, 0x15, 0x00, 0x26, 0xFF, 0x00, 0x75, 0x08])
    u = 0x20
    for kind, main in ((inputs, 0x81), (outputs, 0x91), (features, 0xB1)):
        for rid, n in kind:
            d += bytes([0x85, rid, 0x09, u, 0x96, n & 0xFF, n >> 8, main, 0x02])
            u += 1
    return d + bytes([0xC0])


def parse(rdesc):
    """Short items only (HID 1.11 §6.2.2). Returns (top usage page, top usage, {(kind, report id): payload bytes})."""
    i, depth, page, usage, top = 0, 0, None, None, None
    size_bits = count = 0
    rid = 0
    reports = {}
    while i < len(rdesc):
        b = rdesc[i]
        if b == 0xFE:
            raise ValueError(f"long item at {i}: not used by game pads")
        n = (0, 1, 2, 4)[b & 3]
        if i + 1 + n > len(rdesc):
            raise ValueError(f"item at {i} runs past the end")
        val = int.from_bytes(rdesc[i + 1:i + 1 + n], "little")
        tag = b & 0xFC
        if tag == 0x04:
            page = val
        elif tag == 0x08 and usage is None:
            usage = val
        elif tag == 0xA0:
            if depth == 0:
                if val != 0x01:
                    raise ValueError("the top-level collection is not an application collection")
                top = (page, usage)
            depth += 1
        elif tag == 0xC0:
            depth -= 1
            if depth < 0:
                raise ValueError(f"End Collection without a collection at {i}")
        elif tag == 0x74:
            size_bits = val
        elif tag == 0x94:
            count = val
        elif tag == 0x84:
            if val == 0:
                raise ValueError("report id 0 is reserved")
            rid = val
        elif tag in KINDS:
            if depth == 0:
                raise ValueError(f"main item outside a collection at {i}")
            k = (KINDS[tag], rid)
            reports[k] = reports.get(k, 0) + size_bits * count
        i += 1 + n
    if depth != 0:
        raise ValueError("unbalanced collections")
    if top is None:
        raise ValueError("no application collection")
    for k, bits in reports.items():
        if bits % 8:
            raise ValueError(f"{k[0]} report {k[1]:#04x} is {bits} bits, not whole bytes")
    return top[0], top[1], {k: bits // 8 for k, bits in reports.items()}


def main(argv):
    if len(argv) != 2 or argv[0] != "parse":
        print(__doc__.strip())
        return 2
    with open(argv[1]) as f:
        p = json.load(f)
    if "hid" not in p:
        print("not a HID profile (an evdev pad)")
        return 1
    page, usage, reports = parse(bytes.fromhex(p["hid"]["rdesc"]))
    print(f"usage page {page:#06x} usage {usage:#04x}")
    for (kind, rid), n in sorted(reports.items()):
        print(f"  {kind:7} {rid:#04x} {n} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
