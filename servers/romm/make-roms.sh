#!/usr/bin/env bash
# make-roms.sh — generated test cartridges for RomM, in its folder structure (library/roms/<platform>/).
# Every file is generated here: a valid header where the platform has a simple one, zero padding otherwise.
# No commercial or downloaded ROM is ever stored. Idempotent.
set -euo pipefail
D="${1:?library folder}"
python3 - "$D" <<'PY'
import os, struct, sys, zlib
root = os.path.join(sys.argv[1], "roms")
def put(platform, name, data):
    d = os.path.join(root, platform); os.makedirs(d, exist_ok=True)
    p = os.path.join(d, name)
    if not os.path.exists(p):
        open(p, "wb").write(data)
def gb(title, cgb=False):
    rom = bytearray(32 * 1024)
    rom[0x100:0x104] = b"\x00\xc3\x50\x01"           # nop; jp $0150
    # 0x104-0x133 (the boot logo) stays zero: RomM reads the title and checksums, not the logo
    rom[0x134:0x134 + len(title)] = title.encode()[:15]
    rom[0x143] = 0x80 if cgb else 0x00
    rom[0x147] = 0x00; rom[0x148] = 0x00; rom[0x149] = 0x00
    rom[0x150:0x153] = b"\x18\xfe\x00"               # jr -2: loop forever
    x = 0
    for b in rom[0x134:0x14d]: x = (x - b - 1) & 0xff
    rom[0x14d] = x
    s = sum(rom) - rom[0x14e] - rom[0x14f]
    rom[0x14e:0x150] = struct.pack(">H", s & 0xffff)
    return bytes(rom)
def nes():
    return b"NES\x1a" + bytes([1, 1, 0, 0]) + bytes(8) + bytes(16 * 1024) + bytes(8 * 1024)
put("gb", "IceSuite Test Cart (World).gb", gb("ICESUITE TEST"))
put("gbc", "IceSuite Colour Cart (World).gbc", gb("ICESUITE COLOR", cgb=True))
put("nes", "IceSuite Lab Cart (World).nes", nes())
put("snes", "IceSuite Blank Cart (World).sfc", bytes(512 * 1024))
put("gba", "IceSuite Blank Cart (World).gba", bytes(1024 * 1024))
# a multi-file game: a folder with a .cue and .bin
d = os.path.join(root, "psx", "IceSuite Disc Test (World)"); os.makedirs(d, exist_ok=True)
binp = os.path.join(d, "IceSuite Disc Test (World).bin")
if not os.path.exists(binp): open(binp, "wb").write(bytes(2352 * 300))
cue = os.path.join(d, "IceSuite Disc Test (World).cue")
if not os.path.exists(cue):
    open(cue, "w").write('FILE "IceSuite Disc Test (World).bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n')
print("make-roms: test cartridges in", root)
PY
