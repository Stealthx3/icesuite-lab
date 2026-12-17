#!/usr/bin/env python3
"""compare_icefin.py — the moved profiles must give byte-identical ELDs (P1's comparison gate, data half).

  kit/compare_icefin.py AVSIM_DIR      AVSIM_DIR: a copy of IceFin Player's tests/icefin/avsim

For every profile IceFin Player has, builds the ELD with IceFin's eld.py from IceFin's profile and with this
kit's eld.py from this kit's profile, and compares the bytes. Exit 1 on any difference or missing profile.
"""
import importlib.util, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))


def module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


def main(avsim):
    theirs = module(os.path.join(avsim, "eld.py"), "icefin_eld")
    sys.path.insert(0, HERE)
    ours = module(os.path.join(HERE, "eld.py"), "kit_eld")
    bad = n = 0
    for sub in ("", "public"):
        d = os.path.join(avsim, "profiles", sub)
        for fn in sorted(f for f in os.listdir(d) if f.endswith(".json")):
            n += 1
            a = theirs.build(theirs.load(os.path.join(d, fn)))
            try:
                b = ours.build(ours.load(fn[:-5]))
            except FileNotFoundError:
                print(f"MISSING {fn}"); bad += 1; continue
            same_expect = json.load(open(os.path.join(d, fn))).get("expect") == ours.load(fn[:-5]).get("expect")
            if a != b or not same_expect:
                print(f"DIFF {fn}: eld {'same' if a == b else 'differs'}, expect {'same' if same_expect else 'differs'}"); bad += 1
    print(f"compare: {n} IceFin profiles, {n - bad} identical (ELD bytes and expect), {bad} different")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
