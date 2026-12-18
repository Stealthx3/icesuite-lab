#!/usr/bin/env python3
"""pad.py — present a controller profile as a device inside a guest (kit layer 2). Python 3 stdlib only; root.

  pad.py PROFILE.json [--control FIFO]   create the pad and hold it until SIGTERM (`icesuite lab hw detach`
                                         stops the unit); with --control, presses read from FIFO drive it

--control FIFO (uinput pads): one command per line, e.g. from the QA crawler's pad walk:
  press BTN_A [MS]        a button down, MS milliseconds (default 80), up
  dpad up|down|left|right the hat pushed that way for 80 ms, then centred
  axis ABS_X VALUE        an axis set (and left there)
The FIFO is created (mode 600) and given to the owner of its folder, so an unprivileged walker can write to it.

A uhid profile becomes a HID device with the profile's report descriptor: the kernel binds the driver it would
bind for the real pad (hid-playstation, hid-nintendo; hid-generic where the kernel lacks it). GET_REPORT is
answered from the profile's "hid.replies" (report id as hex -> bytes as hex) or with a zero-filled report of the
declared size. A uinput profile becomes an evdev device with the profile's buttons and axes.
Without --control the pad sits idle. uhid pads take no presses yet (each family packs its own input report). The
uhid plumbing below follows IceFin Player's tests/icefin/web/vpads.py.
"""
import fcntl, json, os, select, signal, struct, sys, time

# linux/uhid.h
UHID_DESTROY, UHID_OUTPUT, UHID_GET_REPORT, UHID_GET_REPORT_REPLY = 1, 6, 9, 10
UHID_CREATE2, UHID_SET_REPORT, UHID_SET_REPORT_REPLY = 11, 13, 14
EV_SIZE = 4 + 4372

# linux/uinput.h, linux/input-event-codes.h
UI_DEV_CREATE, UI_DEV_DESTROY, UI_DEV_SETUP, UI_ABS_SETUP = 0x5501, 0x5502, 0x405C5503, 0x401C5504
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_ABSBIT = 0x40045564, 0x40045565, 0x40045567
EV_SYN, EV_KEY, EV_ABS, BUS_USB = 0, 1, 3, 3
DPAD = {"up": ("ABS_HAT0Y", -1), "down": ("ABS_HAT0Y", 1), "left": ("ABS_HAT0X", -1), "right": ("ABS_HAT0X", 1)}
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


def emit(fd, etype, code, value):
    os.write(fd, struct.pack("llHHi", 0, 0, etype, code, value) + struct.pack("llHHi", 0, 0, EV_SYN, 0, 0))


def drive(fd, ev, w):
    """One control line: press BTN [MS], dpad DIR, axis ABS VALUE (only what the profile declares)."""
    if w[0] == "press":
        if w[1] not in ev["keys"]:
            raise KeyError(f"{w[1]} is not a button of this pad")
        emit(fd, EV_KEY, KEYS[w[1]], 1)
        time.sleep(int(w[2]) / 1000 if len(w) > 2 else 0.08)
        emit(fd, EV_KEY, KEYS[w[1]], 0)
    elif w[0] == "dpad":
        axis, v = DPAD[w[1]]
        if axis not in ev["abs"]:
            raise KeyError("this pad has no hat")
        emit(fd, EV_ABS, ABS[axis], v)
        time.sleep(0.08)
        emit(fd, EV_ABS, ABS[axis], 0)
    elif w[0] == "axis":
        if w[1] not in ev["abs"]:
            raise KeyError(f"{w[1]} is not an axis of this pad")
        emit(fd, EV_ABS, ABS[w[1]], int(w[2]))
    else:
        raise ValueError("press, dpad or axis")


def open_control(path):
    """The control FIFO, owned by its folder's owner; opened read-write so a writer closing it is no EOF."""
    if not path:
        return None
    if os.path.exists(path):
        os.unlink(path)
    os.mkfifo(path, 0o600)
    st = os.stat(os.path.dirname(os.path.abspath(path)))
    os.chown(path, st.st_uid, st.st_gid)
    return os.open(path, os.O_RDWR | os.O_NONBLOCK)


def uinput(p, control=None):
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
    ctl = open_control(control)
    buf = b""
    try:
        while not stop:
            if not select.select([ctl] if ctl is not None else [], [], [], 0.5)[0]:
                continue
            buf += os.read(ctl, 4096)
            *lines, buf = buf.split(b"\n")
            for line in lines:
                try:
                    drive(fd, ev, line.decode().split())
                except (KeyError, ValueError, IndexError) as e:
                    print(f"pad: ignored {line.decode()!r}: {e}", file=sys.stderr, flush=True)
    finally:
        if ctl is not None:
            os.close(ctl)
        fcntl.ioctl(fd, UI_DEV_DESTROY)
        os.close(fd)


def main(argv):
    control = None
    if len(argv) == 3 and argv[1] == "--control":
        control = argv[2]
        argv = argv[:1]
    if len(argv) != 1:
        print(__doc__.strip())
        return 2
    with open(argv[0]) as f:
        p = json.load(f)
    signal.signal(signal.SIGTERM, _term)
    signal.signal(signal.SIGINT, _term)
    if p["transport"] == "uhid":
        if control:
            print("pad: uhid pads take no presses yet; use a uinput pad (xbox-series, 8bitdo-pro2, steam-virtual)", file=sys.stderr)
            return 2
        uhid(p)
    else:
        uinput(p, control)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
