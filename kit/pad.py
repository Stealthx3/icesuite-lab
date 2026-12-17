#!/usr/bin/env python3
"""pad.py — present a controller profile as a device inside a guest (kit layer 2). Python 3 stdlib only; root.

  pad.py PROFILE.json     create the pad and hold it until SIGTERM (`icesuite lab hw detach` stops the unit)

A uhid profile becomes a HID device with the profile's report descriptor: the kernel binds the driver it would
bind for the real pad (hid-playstation, hid-nintendo; hid-generic where the kernel lacks it). GET_REPORT is
answered from the profile's "hid.replies" (report id as hex -> bytes as hex) or with a zero-filled report of the
declared size. A uinput profile becomes an evdev device with the profile's buttons and axes.
The pad sits idle: driving it (presses, sticks, a pad's own handshake) is the scenario's job (`hw play`, PLAN 2.5),
as IceFin Player's tests/icefin/web/vpads.py does today; the uhid plumbing below follows that file.
"""
import fcntl, json, os, select, signal, struct, sys

# linux/uhid.h
UHID_DESTROY, UHID_OUTPUT, UHID_GET_REPORT, UHID_GET_REPORT_REPLY = 1, 6, 9, 10
UHID_CREATE2, UHID_SET_REPORT, UHID_SET_REPORT_REPLY = 11, 13, 14
EV_SIZE = 4 + 4372

# linux/uinput.h, linux/input-event-codes.h
UI_DEV_CREATE, UI_DEV_DESTROY, UI_DEV_SETUP, UI_ABS_SETUP = 0x5501, 0x5502, 0x405C5503, 0x401C5504
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_ABSBIT = 0x40045564, 0x40045565, 0x40045567
EV_SYN, EV_KEY, EV_ABS, BUS_USB = 0, 1, 3, 3
KEYS = {"BTN_A": 0x130, "BTN_B": 0x131, "BTN_X": 0x133, "BTN_Y": 0x134, "BTN_TL": 0x136, "BTN_TR": 0x137,
        "BTN_SELECT": 0x13A, "BTN_START": 0x13B, "BTN_MODE": 0x13C, "BTN_THUMBL": 0x13D, "BTN_THUMBR": 0x13E}
ABS = {"ABS_X": 0, "ABS_Y": 1, "ABS_Z": 2, "ABS_RX": 3, "ABS_RY": 4, "ABS_RZ": 5, "ABS_HAT0X": 0x10, "ABS_HAT0Y": 0x11}

stop = False


def _term(*_):
    global stop
    stop = True


def uhid(p):
    rdesc = bytes.fromhex(p["hid"]["rdesc"])
    sizes = {int(r["id"], 16): r["bytes"] for r in p["hid"]["reports"]}
    replies = {int(k, 16): bytes.fromhex(v) for k, v in p["hid"].get("replies", {}).items()}
    fd = os.open("/dev/uhid", os.O_RDWR | os.O_CLOEXEC)

    def write(t, body):
        os.write(fd, (struct.pack("<I", t) + body).ljust(EV_SIZE, b"\0"))

    write(UHID_CREATE2, struct.pack("<128s64s64sHHIIII", p["name"].encode(), b"icesuite-lab", b"", len(rdesc), BUS_USB,
                                    int(p["vendor"], 16), int(p["product"], 16), int(p["version"], 16), 0) + rdesc)
    try:
        while not stop:
            if not select.select([fd], [], [], 0.5)[0]:
                continue
            ev = os.read(fd, EV_SIZE)
            t = struct.unpack_from("<I", ev)[0]
            if t == UHID_GET_REPORT:
                rid, rnum, _rtype = struct.unpack_from("<IBB", ev, 4)
                data = replies.get(rnum) or (bytes([rnum]) + bytes(sizes[rnum]) if rnum in sizes else None)
                write(UHID_GET_REPORT_REPLY, struct.pack("<IHH", rid, 5, 0) if data is None
                      else struct.pack("<IHH", rid, 0, len(data)) + data)
            elif t == UHID_SET_REPORT:
                write(UHID_SET_REPORT_REPLY, struct.pack("<IH", struct.unpack_from("<I", ev, 4)[0], 0))
    finally:
        write(UHID_DESTROY, b"")
        os.close(fd)


def uinput(p):
    ev = p["evdev"]
    fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK | os.O_CLOEXEC)
    fcntl.ioctl(fd, UI_SET_EVBIT, EV_KEY)
    for k in ev["keys"]:
        fcntl.ioctl(fd, UI_SET_KEYBIT, KEYS[k])
    fcntl.ioctl(fd, UI_SET_EVBIT, EV_ABS)
    for a, (lo, hi, fuzz, flat) in ev["abs"].items():
        fcntl.ioctl(fd, UI_SET_ABSBIT, ABS[a])
        fcntl.ioctl(fd, UI_ABS_SETUP, struct.pack("<Hxx6i", ABS[a], 0, lo, hi, fuzz, flat, 0))
    fcntl.ioctl(fd, UI_DEV_SETUP, struct.pack("<HHHH80sI", BUS_USB, int(p["vendor"], 16), int(p["product"], 16),
                                              int(p["version"], 16), p["name"].encode()[:79], 0))
    fcntl.ioctl(fd, UI_DEV_CREATE)
    try:
        while not stop:
            select.select([], [], [], 0.5)
    finally:
        fcntl.ioctl(fd, UI_DEV_DESTROY)
        os.close(fd)


def main(argv):
    if len(argv) != 1:
        print(__doc__.strip())
        return 2
    with open(argv[0]) as f:
        p = json.load(f)
    signal.signal(signal.SIGTERM, _term)
    signal.signal(signal.SIGINT, _term)
    (uhid if p["transport"] == "uhid" else uinput)(p)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
