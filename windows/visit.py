"""Keeps the lab account's password out of a visit's log and results (windows/visit.sh).
stream PASSWORD_FILE LOG   standard input to standard output and to LOG, the password replaced
tree PASSWORD_FILE DIR     delete each file under DIR that holds it (UTF-8 or UTF-16 text) and name it; exit 1 if any
The password is read from its file here, so it is never an argument."""
import os
import sys

mode, secret_file, target = sys.argv[1:4]
try:
    with open(secret_file, encoding="utf-8") as f:
        secret = f.read().strip()
except FileNotFoundError:
    secret = ""
forms = [secret.encode(e) for e in ("utf-8", "utf-16-le", "utf-16-be")] if secret else []

if mode == "stream":
    out = sys.stdout.buffer
    with open(target, "ab") as log:
        for line in sys.stdin.buffer:
            for form in forms:
                line = line.replace(form, b"[password removed]")
            log.write(line)
            log.flush()
            try:
                out.write(line)
                out.flush()
            except BrokenPipeError:   # the caller stopped reading; the log goes on
                out = open(os.devnull, "wb")
else:
    found = 0
    for folder, _, names in os.walk(target):
        for name in names:
            path = os.path.join(folder, name)
            if os.path.islink(path):
                continue
            with open(path, "rb") as f:
                data = f.read()
            if any(form in data for form in forms):
                os.remove(path)
                found = 1
                print(f"deleted {os.path.relpath(path, target)}: it held the lab account's password")
    sys.exit(found)
