#!/usr/bin/env python3
"""setup_apps.py — first-run setup for RomM and Grimmory in the server guest. Python 3 stdlib only.

Usage: setup_apps.py KIND NAME PORT      (KIND: romm | grimmory; run by servers/<kind>/up.sh)
Creates a throwaway admin "lab" (random password saved to $J/creds.json beside Jellyfin's, mode 600, never
printed), then the library: RomM scans its generated cartridges, Grimmory gets a library on /books. Prints
what the server holds afterwards. Idempotent."""
import base64, http.cookiejar, json, os, secrets, sys, time, urllib.error, urllib.parse, urllib.request

J = os.environ.get("ICESUITE_SERVERS_HOME") or os.path.expanduser("~/servers")
CREDS = os.path.join(J, "creds.json")
JAR = http.cookiejar.CookieJar()
OPENER = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(JAR))


def creds(name):
    c = json.load(open(CREDS)) if os.path.exists(CREDS) else {}
    if name not in c:
        c[name] = {"user": "lab", "password": secrets.token_urlsafe(18)}
        os.makedirs(J, exist_ok=True)
        fd = os.open(CREDS, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)   # never readable by others, not even briefly
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(c, f, indent=1)
    return c[name]


def call(base, method, path, body=None, headers=None, form=False, timeout=60):
    h = {"Accept": "application/json", **(headers or {})}
    csrf = next((k.value for k in JAR if "csrf" in k.name.lower()), None)
    if csrf and method != "GET":
        h["X-CSRFToken"] = csrf   # RomM checks a double-submit CSRF cookie on writes
    data = None
    if body is not None:
        data = urllib.parse.urlencode(body).encode() if form else json.dumps(body).encode()
        h["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
    req = urllib.request.Request(base + path, data=data, method=method, headers=h)
    with OPENER.open(req, timeout=timeout) as r:
        out = r.read()
    return json.loads(out) if out else None


def romm(base, c):
    hb = call(base, "GET", "/api/heartbeat")
    if hb.get("SYSTEM", {}).get("SHOW_SETUP_WIZARD"):
        call(base, "POST", "/api/users", {"username": c["user"], "email": "lab@example.invalid", "password": c["password"], "role": "admin"})
    auth = {"Authorization": "Basic " + base64.b64encode(f'{c["user"]}:{c["password"]}'.encode()).decode()}
    if not call(base, "GET", "/api/platforms", headers=auth):
        call(base, "POST", "/api/tasks/scan", {"type": "quick"}, headers=auth)
    for _ in range(60):
        plats = call(base, "GET", "/api/platforms", headers=auth) or []
        roms = sum(p.get("rom_count", 0) for p in plats)
        if plats and roms:
            break
        time.sleep(3)
    return f"{len(plats)} platforms, {roms} games"


def grimmory(base, c):
    if not call(base, "GET", "/api/v1/setup/status").get("data"):
        call(base, "POST", "/api/v1/setup", {"username": c["user"], "email": "lab@example.invalid", "name": "Lab", "password": c["password"]})
    tok = call(base, "POST", "/api/v1/auth/login", {"username": c["user"], "password": c["password"]})["accessToken"]
    auth = {"Authorization": f"Bearer {tok}"}
    libs = call(base, "GET", "/api/v1/libraries", headers=auth) or []
    if not libs:
        call(base, "POST", "/api/v1/libraries", {"name": "Test Books", "paths": [{"path": "/books"}], "watch": False}, headers=auth)
    last = -1
    for _ in range(60):   # until the scan settles: the same non-zero count twice in a row
        books = call(base, "GET", "/api/v1/books", headers=auth) or []
        if books and len(books) == last:
            break
        last = len(books)
        time.sleep(5)
    libs = call(base, "GET", "/api/v1/libraries", headers=auth) or []
    return f"{len(libs)} libraries, {len(books)} books"


def main():
    kind, name, port = sys.argv[1], sys.argv[2], sys.argv[3]
    base = f"http://127.0.0.1:{port}"
    try:
        held = {"romm": romm, "grimmory": grimmory}[kind](base, creds(name))
    except urllib.error.HTTPError as e:
        raise SystemExit(f"setup: {name}: HTTP {e.code} on {e.url}: {e.read()[:300]!r}")
    print(f"setup: {name}: {held}")


if __name__ == "__main__":
    main()
