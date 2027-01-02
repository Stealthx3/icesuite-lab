"""Writes a lab visit's output to its log without the names of this computer and its user (visit/lab-visit.sh), because
the logs go into the projects' gate documents.
stream IGNORED LOG   standard input to standard output and, cleaned, to LOG (windows/visit.py's arguments)
clean                standard input to standard output, cleaned
VISIT_HIDE holds more to replace: lines of TEXT<tab>PLACEHOLDER."""
import os
import pwd
import re
import socket
import sys

ORDINARY = {"root", "user", "admin", "ubuntu", "debian", "fedora", "runner", "lab", "test", "build", "localhost"}


def rules():
    user = pwd.getpwuid(os.getuid())
    pairs = [line.split("\t") for line in os.environ.get("VISIT_HIDE", "").splitlines() if "\t" in line]
    pairs += [[os.path.expanduser("~"), "~"], [user.pw_dir, "~"]]
    found = [(re.compile(re.escape(text) + r"(?![\w-])"), name)
             for text, name in sorted(pairs, key=lambda p: -len(p[0])) if len(text) > 3]
    host = socket.gethostname()
    words = [(host, "[this computer]"), (host.split(".")[0], "[this computer]"), (user.pw_name, "[user]")]
    words += [(part, "[user]") for part in [user.pw_gecos.split(",")[0]]]
    for word, name in words:
        if len(word) > 1 and word.lower() not in ORDINARY:
            found.append((re.compile(r"(?<![\w-])" + re.escape(word) + r"(?![\w-])", re.I), name))
    # addresses of this computer's networks, and of its network cards
    found.append((re.compile(r"(?<![\d.])(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2,3}(?![\d.]*\d)"), "[address]"))
    found.append((re.compile(r"(?<![\w:])(?:[0-9a-f]{2}:){5}[0-9a-f]{2}(?![\w:])", re.I), "[address]"))
    return found


def main():
    todo = rules()

    def clean(line):
        text = line.decode("utf-8", "surrogateescape")
        for pattern, name in todo:
            text = pattern.sub(lambda _: name, text)
        return text.encode("utf-8", "surrogateescape")

    out = sys.stdout.buffer
    if sys.argv[1] == "clean":
        for line in sys.stdin.buffer:
            out.write(clean(line))
        return
    with open(sys.argv[3], "ab") as log:
        for line in sys.stdin.buffer:
            log.write(clean(line))
            log.flush()
            try:
                out.write(line)
                out.flush()
            except BrokenPipeError:   # the caller stopped reading; the log goes on
                out = open(os.devnull, "wb")


main()
