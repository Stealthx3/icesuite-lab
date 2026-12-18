#!/usr/bin/env python3
"""hw_guest.py — the guest side of `icesuite lab hw` (kit layer 2). Python 3 stdlib only; run as root.

  hw_guest.py display-attach EDID.bin [CONNECTOR [PROFILE]]   the EDID on a connector (default: the first Virtual-*)
  hw_guest.py display-detach [CONNECTOR]            drop the override; the device's own EDID comes back
  hw_guest.py pad-verify PROFILE.json               wait for the pad to appear; print what the kernel made of it
  hw_guest.py status                                overrides in place and pads running
  hw_guest.py display-off|display-on [CONNECTOR]    force the connector disconnected (a TV off at the wall), or back
  hw_guest.py eld-verify PROFILE.json              the HDMI sink's ELD as the kernel reads it (/proc/asound) against an audio profile
  hw_guest.py card-verify PROFILE.json [absent]    an analog or USB audio profile's ALSA card is there (or gone), by its `alsa` names
  hw_guest.py remote-setup PROFILE.json            an IR remote at layer 2: rc-loopback with the profile's keymap
  hw_guest.py remote-press PROFILE.json KEY        send KEY as IR (ir-ctl); print the keys the kernel decodes from it
  hw_guest.py remote-clear                         drop the keymap
  hw_guest.py snapshot                              JSON: the display (connected, preferred mode, HDR), the input devices, the HDMI ELD and the sound cards
  hw_guest.py need drm|uhid|uinput                  can this guest's kernel take it? (exit 1 with the reason)

The EDID goes in /lib/firmware/edid/ and DRM's edid_firmware parameter names it for the connector; the card's
driver is then unbound and bound again so it reads the EDID afresh (a debugfs override would not survive the
driver's own re-read). It lasts until the guest reboots (re-attach after a reboot). Output is one line per fact, `ok ...` or `FAIL ...`; exit 1 on any FAIL.
"""
import glob, json, os, re, select, struct, subprocess, sys, time


FW = "edid/icesuite-lab.bin"           # under /lib/firmware
PARAM = "/sys/module/drm/parameters/edid_firmware"
MARK = "/var/tmp/icesuite-hw/display"   # which profile is on, for status


def connector(name=None):
    conns = sorted(glob.glob("/sys/class/drm/card*-*"))
    pick = [c for c in conns if (name and c.endswith("-" + name)) or (not name and "-Virtual-" in c)]
    if not pick:
        sys.exit(f"FAIL no connector {name or 'Virtual-*'} (found: {[os.path.basename(c) for c in conns]})")
    return pick[0]


def rebind(sysdir):
    """Unbind and bind the card's driver, so it reads the connector's EDID again (through drm.edid_firmware).
    virtio-gpu's driver sits on the virtio device under the PCI one."""
    card = os.path.dirname(sysdir) if os.path.basename(os.path.dirname(sysdir)).startswith("card") else \
        os.path.join("/sys/class/drm", os.path.basename(sysdir).split("-")[0])
    dev = os.path.realpath(os.path.join(card, "device"))
    sub = glob.glob(os.path.join(dev, "virtio*"))
    if sub and os.path.exists(os.path.join(sub[0], "driver")):
        dev = sub[0]
    drv = os.path.realpath(os.path.join(dev, "driver"))
    with open(os.path.join(drv, "unbind"), "w") as f:
        f.write(os.path.basename(dev))
    time.sleep(1)
    with open(os.path.join(drv, "bind"), "w") as f:
        f.write(os.path.basename(dev))
    for _ in range(20):
        time.sleep(0.5)
        if os.path.exists(sysdir):
            return


def display_attach(path, name=None, profile=None):
    data = open(path, "rb").read()
    sysdir = connector(name)
    conn = os.path.basename(sysdir).split("-", 1)[1]
    os.makedirs(os.path.dirname("/lib/firmware/" + FW), exist_ok=True)
    with open("/lib/firmware/" + FW, "wb") as f:
        f.write(data)
    with open(PARAM, "w") as f:
        f.write(f"{conn}:{FW}")
    rebind(sysdir)
    seen = open(os.path.join(sysdir, "edid"), "rb").read()
    modes = open(os.path.join(sysdir, "modes")).read().split()
    with open(MARK, "w") as f:
        f.write(f"{conn} {profile or os.path.basename(path)}\n")
    print(f"{'ok  ' if seen == data else 'FAIL'} {os.path.basename(sysdir)} reports the profile's EDID ({len(seen)} bytes)")
    print(f"ok   modes: {' '.join(dict.fromkeys(modes))}")
    return 0 if seen == data else 1


def display_detach(name=None):
    sysdir = connector(name)
    with open(PARAM, "w") as f:
        f.write("\n")   # an empty write never reaches sysfs
    for x in ("/lib/firmware/" + FW, MARK):
        if os.path.exists(x):
            os.remove(x)
    rebind(sysdir)
    print(f"ok   {os.path.basename(sysdir)} back to the device's own EDID")
    return 0


def display_force(on, name=None):
    sysdir = connector(name)
    if on and os.path.exists(MARK):
        # a profile's EDID is on: rebind, as attach does; a plain re-detect gets the device's own EDID back
        rebind(sysdir)
    else:
        with open(os.path.join(sysdir, "status"), "w") as f:
            f.write("detect" if on else "off")
        time.sleep(0.5)
    print(f"ok   {os.path.basename(sysdir)} {open(os.path.join(sysdir, 'status')).read().strip()}")
    return 0


def edid_hdr(edid):
    """True when a CTA-861 extension has an HDR static metadata data block (extended tag 6)."""
    for i in range(128, len(edid) - 127, 128):
        b = edid[i:i + 128]
        if b[0] != 0x02:
            continue
        j, end = 4, b[2]
        while j < end:
            tag, n = b[j] >> 5, b[j] & 0x1F
            if tag == 7 and n and b[j + 1] == 6:
                return True
            j += 1 + n
    return False


def proc_elds():
    """Every HDMI pin's ELD as the kernel prints it: [{field: value}], sads as (coding, channels, rates)."""
    out = []
    for path in sorted(glob.glob("/proc/asound/card*/eld#*")):
        f, sads = {}, {}
        for ln in open(path).read().splitlines():
            k, _, v = ln.partition("\t")
            v = v.strip()
            m = k.startswith("sad") and k[3:].split("_", 1)
            if m and m[0].isdigit():
                sads.setdefault(int(m[0]), {})[m[1]] = v
            else:
                f[k.strip()] = v
        f["sads"] = sorted((int(d["coding_type"].split("]")[0].strip("["), 16), int(d["channels"]),
                            tuple(sorted(int(r) for r in d.get("rates", "").split("]", 1)[-1].split())))
                           for d in sads.values() if "coding_type" in d)
        f["path"] = path
        out.append(f)
    return out


def eld_verify(path):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import eld   # copied beside this script by `hw attach`
    p = json.load(open(path))
    for _ in range(20):
        elds = [e for e in proc_elds() if e.get("monitor_present") == "1"] if p.get("eld_valid", True) else proc_elds()
        if elds:
            break
        time.sleep(0.5)
    if not elds:
        print("FAIL no HDMI pin reports a monitor (/proc/asound/card*/eld#*)")
        return 1
    e = elds[0]
    if not p.get("eld_valid", True):
        ok = e.get("eld_valid") == "0"
        print(f"{'ok  ' if ok else 'FAIL'} {e['path']}: eld_valid {e.get('eld_valid')} (standby: 0)")
        return 0 if ok else 1
    want = sorted((eld.CODING[x["codec"]], int(x["channels"]), tuple(sorted(int(r) for r in x["rates"]))) for x in p["sads"])
    fails = []
    if e.get("eld_valid") != "1":
        fails.append(f"eld_valid {e.get('eld_valid')}")
    if e.get("monitor_name") != p["monitor_name"]:
        fails.append(f"monitor_name {e.get('monitor_name')!r} != {p['monitor_name']!r}")
    if e["sads"] != want:
        fails.append(f"short audio descriptors {e['sads']} != {want}")
    print(f"{'ok  ' if not fails else 'FAIL'} {e['path']}: {p['monitor_name']}, {len(want)} SADs"
          + ("" if not fails else ": " + "; ".join(fails)))
    return 0 if not fails else 1


# linux/input-event-codes.h: the keys IR remote profiles use
KEYCODES = {"KEY_UP": 103, "KEY_DOWN": 108, "KEY_LEFT": 105, "KEY_RIGHT": 106, "KEY_OK": 352, "KEY_ENTER": 28,
            "KEY_EXIT": 174, "KEY_BACK": 158, "KEY_HOME": 102, "KEY_MENU": 139, "KEY_INFO": 358, "KEY_MEDIA": 226,
            "KEY_PLAYPAUSE": 164, "KEY_PLAY": 207, "KEY_PAUSE": 119, "KEY_STOP": 128, "KEY_FASTFORWARD": 208,
            "KEY_REWIND": 168, "KEY_NEXT": 407, "KEY_PREVIOUS": 412, "KEY_VOLUMEUP": 115, "KEY_VOLUMEDOWN": 114,
            "KEY_MUTE": 113, "KEY_POWER": 116}
KEYNAMES = {v: k for k, v in KEYCODES.items()}


def loopback():
    """The rc-loopback device: (its rc folder, its lirc device for sending, its input event device for reading)."""
    subprocess.run(["modprobe", "rc-loopback"], capture_output=True)
    for _ in range(10):
        for rc in sorted(glob.glob("/sys/class/rc/rc*")):
            ue = open(os.path.join(rc, "uevent")).read()
            if "DRV_NAME=rc-loopback" in ue:
                lirc = glob.glob(os.path.join(rc, "lirc*"))
                ev = glob.glob(os.path.join(rc, "input*", "event*"))
                if lirc and ev:
                    return rc, "/dev/" + os.path.basename(lirc[0]), "/dev/input/" + os.path.basename(ev[0])
        time.sleep(0.5)
    sys.exit("FAIL no rc-loopback device (the hw image's kernel has it; the cloud kernel does not)")


def remote_setup(path):
    p = json.load(open(path))
    rc, _lirc, _ev = loopback()
    toml = "/var/tmp/icesuite-hw/remote.toml"
    with open(toml, "w") as f:
        f.write(f'[[protocols]]\nname = "{p["name"]}"\nprotocol = "{p["protocol"].split("_")[0]}"\n')
        if "_" in p["protocol"]:
            f.write(f'variant = "{p["protocol"]}"\n')
        f.write("[protocols.scancodes]\n" + "".join(f'{v} = "{k}"\n' for k, v in p["keymap"].items()))
    r = subprocess.run(["ir-keytable", "-s", os.path.basename(rc), "-c", "-w", toml], capture_output=True, text=True)
    ok = r.returncode == 0
    print(f"{'ok  ' if ok else 'FAIL'} {os.path.basename(rc)} (rc-loopback): {len(p['keymap'])} keys, protocol {p['protocol']}"
          + ("" if ok else f": {r.stderr.strip()}"))
    return 0 if ok else 1


def remote_press(path, key):
    p = json.load(open(path))
    if key not in p["keymap"]:
        sys.exit(f"FAIL {key} is not on {p['name']}")
    _rc, lirc, ev = loopback()
    fd = os.open(ev, os.O_RDONLY | os.O_NONBLOCK)
    try:
        while select.select([fd], [], [], 0)[0]:
            os.read(fd, 24 * 64)   # drop anything pending
        subprocess.run(["ir-ctl", "-d", lirc, "-S", f"{p['protocol']}:{p['keymap'][key]}"], check=True, capture_output=True)
        keys, end = [], time.monotonic() + 2
        while time.monotonic() < end:
            if not select.select([fd], [], [], 0.2)[0]:
                continue
            data = os.read(fd, 24 * 64)
            for i in range(0, len(data) - 23, 24):
                _s, _us, typ, code, val = struct.unpack_from("<qqHHi", data, i)
                if typ == 1 and val == 1:
                    keys.append(KEYNAMES.get(code, f"code {code}"))
            if keys:
                time.sleep(0.3)   # the key-up after it
                break
    finally:
        os.close(fd)
    ok = keys == [key]
    print(f"{'ok  ' if ok else 'FAIL'} {key} sent as {p['protocol']}:{p['keymap'][key]}; the kernel decoded {keys or 'nothing'}")
    return 0 if ok else 1


def remote_clear():
    rc, _l, _e = loopback()
    subprocess.run(["ir-keytable", "-s", os.path.basename(rc), "-c"], capture_output=True)
    print(f"ok   {os.path.basename(rc)} keymap cleared")
    return 0


def cards():
    """Every ALSA card: {id, driver, name, codecs, pins} from /proc/asound/cards and each card's codec#* files
    (pins: the pins' default device types, as "Speaker", "Mic" or "Digital Out")."""
    out = []
    for ln in open("/proc/asound/cards").read().splitlines():
        m = re.match(r"\s*(\d+) \[(\S+)\s*\]: (\S+) - (.*)$", ln)
        if not m:
            continue
        codecs, pins = [], set()
        for f in sorted(glob.glob(f"/proc/asound/card{m[1]}/codec#*")):
            text = open(f).read()
            if text.startswith("Codec: "):
                codecs.append(text.splitlines()[0][7:].strip())
            pins.update(re.findall(r"Pin Default 0x[0-9a-f]+: \[[^]]*\] (.+?) at ", text))
        out.append({"id": m[2], "driver": m[3], "name": m[4].strip(), "codecs": codecs, "pins": sorted(pins)})
    return out


def card_matches(card, match):
    lists = {"codec": "codecs", "pin": "pins"}
    return all((v in card[lists[k]]) if k in lists else card.get(k) == v for k, v in match.items())


def card_verify(path, absent=False):
    p = json.load(open(path))
    want = p["alsa"]
    for _ in range(20):   # a USB card takes a moment to probe or go
        hit = [c for c in cards() if card_matches(c, want)]
        if bool(hit) != absent:
            break
        time.sleep(0.5)
    if absent:
        ok = not hit
        print(f"{'ok  ' if ok else 'FAIL'} card {want}: {'gone' if ok else 'still there'}")
    else:
        ok = bool(hit)
        print(f"{'ok  ' if ok else 'FAIL'} card {want}: " + (f"card {hit[0]['id']} ({hit[0]['name']}, codecs {hit[0]['codecs']})"
                                                             if ok else f"not among {[c['name'] for c in cards()]}"))
        if ok:   # it plays the profile's channels and refuses more (a player must downmix)
            ch, rate = p["channels"], p.get("rates", [48000])[0]
            plays = [aplay(hit[0]["id"], n, rate) for n in (ch, 6 if ch < 6 else 8)]
            ok = plays == [True, False]
            print(f"{'ok  ' if ok else 'FAIL'} card {hit[0]['id']}: {ch} channels at {rate} Hz {'play' if plays[0] else 'refused'}, "
                  f"{6 if ch < 6 else 8} channels {'refused' if not plays[1] else 'play'}")
    return 0 if ok else 1


def aplay(card, channels, rate):
    """A second of silence straight to the card's first PCM (no plug layer): True when the card takes it."""
    r = subprocess.run(["timeout", "10", "aplay", "-q", "-D", f"hw:CARD={card},DEV=0", "-c", str(channels), "-r", str(rate),
                        "-f", "S16_LE", "-d", "1", "/dev/zero"], capture_output=True)
    return r.returncode == 0


def snapshot():
    st = {"display": None, "ids": [], "inputs": []}
    conns = sorted(glob.glob("/sys/class/drm/card*-Virtual-*"))
    if conns:
        c = conns[0]
        connected = open(os.path.join(c, "status")).read().strip() == "connected"
        modes = open(os.path.join(c, "modes")).read().split()
        edid = open(os.path.join(c, "edid"), "rb").read()
        st["display"] = {"connected": connected, "preferred": modes[0] if connected and modes else None,
                         "hdr": edid_hdr(edid) if connected else False}
    ids, names = set(), set()
    for b in open("/proc/bus/input/devices").read().split("\n\n"):
        for ln in b.splitlines():
            if ln.startswith("I: Bus=0003"):
                f = dict(x.split("=") for x in ln[3:].split())
                ids.add(f"{f['Vendor']}:{f['Product']}")
            elif ln.startswith("N: Name="):
                names.add(ln.split("=", 1)[1].strip('"'))
    for d in glob.glob("/sys/bus/hid/devices/0003:*"):
        _bus, v, p = os.path.basename(d).split(".")[0].split(":")
        ids.add(f"{v.lower()}:{p.lower()}")
    st["ids"], st["inputs"] = sorted(ids), sorted(names)
    elds = [e for e in proc_elds() if e.get("monitor_present") == "1" and e.get("eld_valid") == "1"]
    st["audio"] = elds[0].get("monitor_name") if elds else None
    st["cards"] = cards()
    print(json.dumps(st))
    return 0


def pad_verify(path):
    p = json.load(open(path))
    vid, pid = p["vendor"].upper(), p["product"].upper()
    for _ in range(20):
        if p["transport"] == "uhid":
            devs = glob.glob(f"/sys/bus/hid/devices/0003:{vid}:{pid}.*")
            for d in devs:
                rd = open(os.path.join(d, "report_descriptor"), "rb").read()
                drv = os.path.basename(os.path.realpath(os.path.join(d, "driver"))) if os.path.exists(os.path.join(d, "driver")) else "none"
                ok = rd == bytes.fromhex(p["hid"]["rdesc"])
                print(f"{'ok  ' if ok else 'FAIL'} HID {os.path.basename(d)}: report descriptor "
                      f"{'matches' if ok else 'differs'}; driver {drv}")
                return 0 if ok else 1
        else:
            blocks = open("/proc/bus/input/devices").read().split("\n\n")
            for b in blocks:
                if f"Vendor={p['vendor']} Product={p['product']}" in b and f'Name="{p["name"]}"' in b:
                    handlers = [ln.split("=", 1)[1] for ln in b.splitlines() if ln.startswith("H: Handlers=")]
                    print(f"ok   evdev {p['name']} ({p['vendor']}:{p['product']}): {handlers[0] if handlers else ''}")
                    return 0
        time.sleep(0.5)
    print(f"FAIL {p['name']} ({p['vendor']}:{p['product']}) did not appear")
    return 1


def status():
    if os.path.exists(MARK):
        conn, prof = open(MARK).read().split()
        print(f"display {conn}: {prof} (drm.edid_firmware={open(PARAM).read().strip()})")
    r = subprocess.run(["systemctl", "list-units", "--plain", "--no-legend", "icesuite-hw-*"], capture_output=True, text=True)
    for ln in r.stdout.splitlines():
        print(f"pad {ln.split()[0].removeprefix('icesuite-hw-').removesuffix('.service')}: {ln.split()[3]}")
    return 0


CLOUD = ("Debian's cloud kernel ({}) has none: install the generic kernel (linux-image-amd64) in the guest, "
         "or use a base with it")


def need(what):
    rel = os.uname().release
    mod = {"uhid": "uhid", "uinput": "uinput", "drm": "virtio_gpu"}[what]
    subprocess.run(["modprobe", mod], capture_output=True)
    ok = {"uhid": lambda: os.path.exists("/dev/uhid"), "uinput": lambda: os.path.exists("/dev/uinput"),
          "drm": lambda: bool(glob.glob("/sys/class/drm/card*-*"))}[what]()
    if ok:
        print(f"ok   {what}")
        return 0
    why = {"uhid": "no /dev/uhid", "uinput": "no /dev/uinput (CONFIG_INPUT_UINPUT)",
           "drm": "no DRM connectors (no virtio-gpu driver)"}[what]
    print(f"FAIL {why}: " + (CLOUD.format(rel) if "cloud" in rel else f"kernel {rel}"))
    return 1


def main(a):
    if a[:1] == ["display-attach"] and len(a) in (2, 3, 4):
        return display_attach(*a[1:])
    if a[:1] == ["display-detach"] and len(a) in (1, 2):
        return display_detach(*a[1:])
    if a[:1] == ["pad-verify"] and len(a) == 2:
        return pad_verify(a[1])
    if a[:1] == ["need"] and len(a) == 2 and a[1] in ("drm", "uhid", "uinput"):
        return need(a[1])
    if a[:1] in (["display-off"], ["display-on"]) and len(a) in (1, 2):
        return display_force(a[0] == "display-on", *a[1:])
    if a[:1] == ["eld-verify"] and len(a) == 2:
        return eld_verify(a[1])
    if a[:1] == ["card-verify"] and len(a) in (2, 3) and a[2:] in ([], ["absent"]):
        return card_verify(a[1], len(a) == 3)
    if a[:1] == ["remote-setup"] and len(a) == 2:
        return remote_setup(a[1])
    if a[:1] == ["remote-press"] and len(a) == 3:
        return remote_press(a[1], a[2])
    if a == ["remote-clear"]:
        return remote_clear()
    if a == ["snapshot"]:
        return snapshot()
    if a == ["status"]:
        return status()
    print(__doc__.strip())
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
