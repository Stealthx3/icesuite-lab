#!/usr/bin/env python3
"""qmp.py — one-shot QMP client for the layer-3 guest (`icesuite lab hw av`). Python 3 stdlib only.

  qmp.py SOCKET COMMAND [ARGS-JSON]   e.g. qmp.py qmp.sock qom-set '{"path": "/machine/peripheral/sink",
                                      "property": "connected", "value": false}'
Prints the command's "return" as JSON; exit 1 with the error on stderr.
"""
import json, socket, sys


def call(sock_path, command, args=None, timeout=30):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(timeout)
    s.connect(sock_path)
    f = s.makefile("rw")
    json.loads(f.readline())                                    # the greeting
    for cmd in ({"execute": "qmp_capabilities"}, {"execute": command, **({"arguments": args} if args else {})}):
        f.write(json.dumps(cmd) + "\n")
        f.flush()
        while True:
            r = json.loads(f.readline())
            if "event" not in r:
                break
        if "error" in r:
            raise RuntimeError(f"{cmd['execute']}: {r['error'].get('desc', r['error'])}")
    s.close()
    return r.get("return")


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        print(__doc__.strip())
        sys.exit(2)
    try:
        print(json.dumps(call(sys.argv[1], sys.argv[2], json.loads(sys.argv[3]) if len(sys.argv) == 4 else None)))
    except (OSError, RuntimeError, ValueError) as e:
        print(f"qmp: {e}", file=sys.stderr)
        sys.exit(1)
