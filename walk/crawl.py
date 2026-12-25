#!/usr/bin/env python3
"""crawl.py — the QA crawler (lab plan, "The QA crawler"): walks every screen of a web interface by mouse and by
keyboard, and saves screenshots and a report. Python 3 stdlib only; runs in a lab guest next to the browser.

  crawl.py TARGET.json --out DIR [--launch BROWSER | --cdp PORT] [--input mouse,keys,arrows,pad] [--budget-min N]
           [--per-kind N] [--judged FILE] [--creds FILE]

TARGET.json describes the interface (walk/targets/*.json): its start URL, how to sign in, how a URL becomes a
screen (route rules), which controls never to press (danger, or danger_extra beside the default list), and the
screens a complete walk must reach.
The sign-in is a form, or a list of steps (load, wait, fill, eval, reconnect) for an app that signs in by script.
Its credentials come from --creds (a server guest's generated ones) or the environment (WALK_USER, WALK_PASSWORD,
WALK_SERVER) and never reach the report. WALK_START overrides the target's start URL; WALK_ORIGIN keeps its path
and hash on another origin. A start with no scheme (#/home) is taken from the page of an app already running
(--cdp, its page picked by --page or the target's "page").

A walk is breadth first from the start screen. On each screen every visible control is found; controls of one
kind (tag and classes) are tried up to --per-kind times. Each try starts from a fresh load of the screen, presses
the control (a click, or Tab to it and Enter), and records what happened: a new screen (and whether Back returns),
a dialog (and whether Escape closes it), a menu opened in place (whose items the mouse walk tries in turn), a new
tab, or nothing. The keyboard walk also checks that focus can be seen on each control Tab reaches, and which
controls Tab never reaches. The pad walk drives a real pad in the guest (kit/pad.py --control FIFO, a uinput family)
into a Chromium with a window (--headful) or an app: from a fresh load
the D-pad maps which controls focus can reach and by which presses, then each is pressed with A (the target's
"pad.activate") and left with B ("pad.back"). A walk is complete when every screen it found has been walked within
the budget. A TV layout, where the arrow keys move focus and Tab doesn't, is walked by arrows (--input arrows, or
the target's "inputs"): the same map of presses as the pad, made with the arrow keys, each control pressed with Enter
and left with the target's "arrows.back" (default Escape). Findings: back-fails, dialog-keeps-escape, focus-invisible,
tab-skips, arrows-no-response, arrows-skips, pad-unseen, pad-no-response, pad-skips, js-error, http-error, required-missing. Rules in --judged mark findings already judged by a person.
Exit 0 when every walk is complete, 1 when one ran out of budget or missed a required screen, 2 on bad usage.
"""
import argparse
import base64, json, os, re, shutil, socket, subprocess, sys, tempfile, time, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cdp  # noqa: E402

# Every visible, enabled control; nested controls count once (the outermost). key: a path of tag:index steps.
CONTROLS_JS = r"""(() => {
  const SEL = 'a[href],button,summary,select,input[type=checkbox],input[type=radio],[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=switch],[tabindex]:not([tabindex="-1"])';
  const all = [...document.querySelectorAll(SEL)];
  const vis = (e) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && !e.disabled
      && !e.closest('[aria-hidden="true"],[inert]') && e.getAttribute('aria-disabled') !== 'true';
  };
  const key = (e) => { const p = []; for (; e && e.parentElement && e !== document.body; e = e.parentElement) {
    const sib = [...e.parentElement.children].filter((x) => x.tagName === e.tagName);
    p.unshift(e.tagName.toLowerCase() + (sib.length > 1 ? ':' + sib.indexOf(e) : '')); } return p.join('/'); };
  const label = (e) => (e.getAttribute('aria-label') || e.innerText || e.title || e.value || e.getAttribute('alt') || '')
    .trim().replace(/\s+/g, ' ').slice(0, 60);
  const STATE = /(^|-)(active|selected|focus|focused|hover|open|current|disabled|checked|loading)$/;
  const kind = (e) => [e.tagName.toLowerCase(), e.getAttribute('role') || '', ...[...e.classList].filter((c) => !STATE.test(c)).sort()].join('.');
  const set = new Set(all.filter(vis));
  return [...set].filter((e) => { for (let a = e.parentElement; a; a = a.parentElement) if (set.has(a)) return false; return true; })
    .map((e) => ({ key: key(e), label: label(e), kind: kind(e), href: e.href || '', target: e.target || '',
                   download: e.hasAttribute && e.hasAttribute('download'), tabbable: e.tabIndex >= 0 }));
})()"""
FIND_JS = r"""((k) => { for (const e of document.querySelectorAll('*')) {
  let p = [], x = e; for (; x && x.parentElement && x !== document.body; x = x.parentElement) {
    const sib = [...x.parentElement.children].filter((y) => y.tagName === x.tagName);
    p.unshift(x.tagName.toLowerCase() + (sib.length > 1 ? ':' + sib.indexOf(x) : '')); }
  if (p.join('/') === k) return e; } return null; })"""
ACTIVE_KEY_JS = r"""(() => { let e = document.activeElement; if (!e || e === document.body) return null;
  const p = []; for (; e && e.parentElement && e !== document.body; e = e.parentElement) {
    const sib = [...e.parentElement.children].filter((x) => x.tagName === e.tagName);
    p.unshift(e.tagName.toLowerCase() + (sib.length > 1 ? ':' + sib.indexOf(e) : '')); } return p.join('/'); })()"""
# focus visible: the control's pixels (with a margin for a ring) differ between focused and not
RECT_JS = r"""(() => { const e = document.activeElement; if (!e || e === document.body) return null;
  const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()"""
# after an arrow press on a scrolling screen: what focus is on, where it is, and how far the page and every scrolling
# box around it have scrolled; the screen has settled when this stops changing (a guide scrolls after focus moves)
MOTION_JS = r"""(() => { const e = document.activeElement; const out = [scrollX, scrollY];
  if (e && e !== document.body) { const r = e.getBoundingClientRect(); out.push(Math.round(r.left), Math.round(r.top));
    for (let a = e.parentElement; a && a !== document.body; a = a.parentElement)
      if (a.scrollHeight > a.clientHeight || a.scrollWidth > a.clientWidth) out.push(a.scrollLeft, a.scrollTop); }
  return JSON.stringify(out); })()"""
DIALOG_JS = r"""(() => [...document.querySelectorAll('[role=dialog],[role=alertdialog],dialog[open],[aria-modal="true"]')]
  .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; }).length)()"""
KEYS = {"Tab": 9, "Enter": 13, "Escape": 27, "Backspace": 8, "ArrowLeft": 37, "ArrowUp": 38, "ArrowRight": 39, "ArrowDown": 40}
ARROWS = {"down": "ArrowDown", "right": "ArrowRight", "up": "ArrowUp", "left": "ArrowLeft"}
SPATIAL = ("pad", "arrows")   # walks that move focus by direction, from a map of presses
DIRS = ("down", "right", "up", "left")
DEFAULT_DANGER = (r"\b(delete|remove|log ?out|sign ?out|reset|erase|wipe|uninstall|shut ?down|restart|reboot|purge|"
                  r"clear|empty|scan|save|apply|upload|import|update|install|disable|revoke|"
                  r"favou?rites?|like|unlike|rate|rating|add to|mark as|hide|unhide|set as|exit|quit)\b")


class Walker:
    def __init__(self, page, target, out, args):
        self.p, self.t, self.out, self.a = page, target, out, args
        self.focus_shots, self.focus_shot = {}, None
        self.origin = "{0.scheme}://{0.netloc}".format(urllib.parse.urlparse(target["start"]))
        self.routes = [(re.compile(a), b) for a, b in target.get("routes", [])]
        danger = target.get("danger", DEFAULT_DANGER)
        if target.get("danger_extra"):   # the target's own controls that change data, beside the default list
            danger = f"(?:{danger})|(?:{target['danger_extra']})"
        self.danger = re.compile(danger, re.I)
        self.settle = float(target.get("settle", 1.0))
        self.shot_n = 0
        self.labels = {}

    # ---- the page ---------------------------------------------------------------------------------------------
    def route(self, url):
        u = urllib.parse.urlparse(url)
        r = u.path or "/"
        if u.fragment.startswith("/"):
            r += "#" + u.fragment.split("?")[0]
        for rx, rep in self.routes:
            r = rx.sub(rep, r)
        return r

    def wait(self, seconds=None):
        self.p.pump(self.settle if seconds is None else seconds)

    def load(self, url):
        """A fresh load of a screen. Where only the hash differs (a hash-routed app), navigating keeps the document,
        and with it focus and open menus, so it is reloaded."""
        same_doc = "#" in url and self.p.eval("location.href.split('#')[0]") == url.split("#")[0]   # a path URL reloads by itself
        self.p.send("Page.navigate", {"url": url})
        if same_doc:
            self.wait(0.3)
            self.p.send("Page.reload", {"ignoreCache": False})
        for _ in range(40):
            self.wait(0.25)
            if self.p.eval("document.readyState") == "complete":
                break
        self.wait()

    def href(self):
        return self.p.eval("location.href")

    def key(self, name):
        vk = KEYS[name]
        text = {"Enter": "\r"}.get(name, "")
        for t in ("keyDown", "keyUp"):
            self.p.send("Input.dispatchKeyEvent", {"type": t, "key": name, "code": name, "windowsVirtualKeyCode": vk,
                                                   "nativeVirtualKeyCode": vk, **({"text": text} if text and t == "keyDown" else {})})

    def click(self, k):
        xy = self.p.eval(f"(() => {{ const e = ({FIND_JS})({json.dumps(k)}); if (!e) return null;"
                         " e.scrollIntoView({block: 'center', inline: 'center'}); const r = e.getBoundingClientRect();"
                         " return [r.left + r.width / 2, r.top + r.height / 2]; })()")
        if not xy:
            return False
        for t in ("mouseMoved", "mousePressed", "mouseReleased"):
            self.p.send("Input.dispatchMouseEvent", {"type": t, "x": xy[0], "y": xy[1], "button": "left", "clickCount": 1})
        return True

    def tab_order(self, limit=300):
        """Tab from the top of a fresh screen until focus comes round again: the keys of what it reached, and
        whether focus could be seen on each."""
        self.p.eval("document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0)")
        order, seen = [], {}
        for _ in range(limit):
            self.key("Tab")
            self.wait(0.05)
            k = self.p.eval(ACTIVE_KEY_JS)
            if k is None or k in seen:
                break
            seen[k] = self.seen_with_crop(k)
            order.append(k)
            if seen[k] is False:
                self.labels[k] = self.p.eval("(() => { const e = document.activeElement; return (e.getAttribute('aria-label') || "
                                             "e.innerText || e.title || '').trim().replace(/\\s+/g, ' ').slice(0, 60); })()")
        return order, seen

    # ---- a pad (kit/pad.py --control FIFO) -----------------------------------------------------------------------
    def pad(self, line, settle=None):
        try:   # non-blocking: a FIFO with no pad reading it would hang the walk
            fd = os.open(self.a.pad_control, os.O_WRONLY | os.O_NONBLOCK)
        except OSError as e:
            raise SystemExit(f"crawl: no pad reads {self.a.pad_control} ({e.strerror}): is kit/pad.py running?") from None
        try:
            os.write(fd, (line + "\n").encode())
        finally:
            os.close(fd)
        time.sleep(0.12)
        self.wait(float(self.t.get("pad", {}).get("settle", 0.3)) if settle is None else settle)

    def pad_fresh(self, url):
        """A fresh load, then the target's wake press (a page sees a pad only once it has been used on that page)."""
        self.load(url)
        if self.t.get("pad", {}).get("gamepad_api", True):
            self.p.eval("typeof navigator.getGamepads === 'function' && navigator.getGamepads().length")   # Chromium polls once asked
            time.sleep(0.3)
        wake = self.t.get("pad", {}).get("wake", "dpad up")
        if wake:
            self.pad(wake)

    # ---- moving focus by direction: a pad's D-pad, or the arrow keys of a TV layout ---------------------------------
    def move(self, how, d):
        if how == "pad":
            self.pad(f"dpad {d}")
        else:
            self.key(ARROWS[d])
            self.wait(float(self.t.get("arrows", {}).get("settle", 0.3)))
            if self.scrolling():
                self.motion_settles()

    def scrolling(self):
        """Is this a screen that scrolls after focus moves (the target's "arrows.scrolling", a pattern on the route)?
        There focus is read only once the scroll has finished, so a control reached by a press isn't missed."""
        pat = self.t.get("arrows", {}).get("scrolling", "")
        return bool(pat) and re.search(pat, self.route(self.href()) or "") is not None

    def motion_settles(self, timeout=None):
        """Wait until focus, its box and every scroll offset around it stay the same for three reads running."""
        timeout = float(self.t.get("arrows", {}).get("scroll_settle", 3.0)) if timeout is None else timeout
        end, last, same = time.time() + timeout, None, 0
        while time.time() < end:
            m = self.p.eval(MOTION_JS)
            same = same + 1 if m == last else 0
            if same >= 2:
                return True
            last = m
            time.sleep(0.1)
        return False

    def fresh(self, how, url):
        if how == "pad":
            return self.pad_fresh(url)
        self.load(url)
        wake = self.t.get("arrows", {}).get("wake", "")   # e.g. "down" when nothing has focus until a key is pressed
        if wake:
            self.move(how, wake)
        self.focus_settles()

    def focus_settles(self, timeout=6.0):
        """A TV layout focuses its first control once the screen has drawn: wait until focus stays put, so presses
        replayed from here lead where they led before."""
        end, last, same = time.time() + timeout, None, 0
        while time.time() < end:
            k = self.p.eval(ACTIVE_KEY_JS)
            same = same + 1 if k is not None and k == last else 0
            if same >= 2:   # the same control three reads running
                return k
            last = k
            time.sleep(0.3)
        return last

    def activate(self, how):
        if how == "pad":
            self.pad(f"press {self.t.get('pad', {}).get('activate', 'BTN_A')}", 0)
        else:
            self.key(self.t.get("arrows", {}).get("activate", "Enter"))

    def back(self, how):
        """Leave a screen or dialog the way the input does: the pad's B, or the target's back key (default Escape)."""
        if how == "pad":
            self.pad(f"press {self.t.get('pad', {}).get('back', 'BTN_B')}")
        else:
            self.key(self.t.get("arrows", {}).get("back", "Escape"))
            self.wait()

    @staticmethod
    def ways(edges, start):
        """The shortest known presses from start to each control (breadth-first over the presses made so far)."""
        way, todo = {start: []}, [start]
        while todo:
            a = todo.pop(0)
            for (x, d), b in edges.items():
                if x == a and b is not None and b not in way:
                    way[b] = way[a] + [d]
                    todo.append(b)
        return way

    def pad_map(self, url, t0, budget, how="pad"):
        """Every control the D-pad (or the arrow keys) reaches from a fresh load, with the presses that reach it.
        Focus is assumed to depend only on where it is: from each control each direction is tried once. Whether
        focus can be seen is checked on each control as it is first reached."""
        self.fresh(how, url)
        self.pad_seen = (how != "pad" or not self.t.get("pad", {}).get("gamepad_api", True)   # an app that reads the pad itself (SDL)
                         or self.p.eval("typeof navigator.getGamepads !== 'function' || [...navigator.getGamepads()].some(Boolean)"))
        here = self.p.eval(ACTIVE_KEY_JS)
        paths = {here: []}
        self.seen_focus = {here: self.seen_with_crop(here)} if here else {}
        todo = [(here, d) for d in DIRS]
        edges = {}   # (control, direction) -> where that press led, on this screen
        while todo and time.time() - t0 < budget:
            way = self.ways(edges, here)   # the known presses from here to every control reached so far
            nxt = min(todo, key=lambda x: len(way[x[0]]) if x[0] in way else 1 << 20)
            todo.remove(nxt)
            node, d = nxt
            if node != here and node in way:   # there by known presses, without a reload
                for step in way[node]:
                    self.move(how, step)
                here = self.p.eval(ACTIVE_KEY_JS)
            if node != here:                    # else a fresh load and the presses from it
                self.fresh(how, url)
                for step in paths[node]:
                    self.move(how, step)
                here = self.p.eval(ACTIVE_KEY_JS)
                if here != node:          # not where the presses led last time: leave that control
                    continue
            if self.route(self.href()) != self.route(url):   # a press left the screen: back to it
                here = None
                continue
            self.move(how, d)
            here = self.p.eval(ACTIVE_KEY_JS)
            if self.route(self.href()) == self.route(url):
                edges[(node, d)] = here
            else:
                here = None
            if here is not None and here not in paths:
                paths[here] = paths[node] + [d]
                if here and how == "arrows":
                    self.seen_focus[here] = self.seen_with_crop(here)
                todo += [(here, x) for x in DIRS]
        paths.pop(None, None)
        return paths

    def seen_with_crop(self, key):
        self.focus_shot = None
        ok = self.focus_seen()
        if self.focus_shot:
            self.focus_shots[key] = self.focus_shot
        return ok

    def settled_rect(self, timeout=3.0):
        """The focused control's box once it stops moving (a TV layout scrolls the focused row into view)."""
        end, last = time.time() + timeout, None
        while time.time() < end:
            r = self.p.eval(RECT_JS)
            if r is not None and r == last:
                return r
            last = r
            time.sleep(0.15)
        return last

    def focus_seen(self):
        """Can a person see where focus is? The focused control's pixels against the same pixels unfocused."""
        r = self.settled_rect()
        if not r or r[2] < 1 or r[3] < 1:
            return None
        vw, vh = self.p.eval("[innerWidth, innerHeight]")
        if r[0] < 0 or r[1] < 0 or r[0] + r[2] > vw or r[1] + r[3] > vh:   # off screen: bring it in, as a person would scroll
            self.p.eval("document.activeElement.scrollIntoView({block: 'center', inline: 'center'})")
            r = self.settled_rect()
            if not r or r[0] + r[2] < 0 or r[1] + r[3] < 0 or r[0] > vw or r[1] > vh:
                return None
        sx, sy = self.p.eval("[scrollX, scrollY]")   # a screenshot's clip is in document coordinates, the box in the viewport's
        clip = {"x": max(r[0] + sx - 4, 0), "y": max(r[1] + sy - 4, 0), "width": r[2] + 8, "height": r[3] + 8, "scale": 1}
        grab = lambda: self.p.send("Page.captureScreenshot", {"format": "png", "clip": clip})["data"]  # noqa: E731
        self.wait(0.3)     # the focus ring's transition settles
        on = grab()
        self.p.eval("window.__walkFocus = document.activeElement; document.activeElement.blur()")
        self.wait(0.3)     # transitions settle
        off = grab()
        back = self.p.eval("document.activeElement === window.__walkFocus")   # a TV layout may take focus straight back
        self.p.eval("window.__walkFocus && window.__walkFocus.focus()")
        if back:
            return None    # no unfocused picture to compare with
        if on == off:      # the two crops, for a person to check the finding
            self.shot_n += 1
            os.makedirs(os.path.join(self.out, "shots"), exist_ok=True)
            base = f"{self.shot_n:04d}-focus"
            for name, data in ((f"{base}-on.png", on), (f"{base}-off.png", off)):
                with open(os.path.join(self.out, "shots", name), "wb") as f:
                    f.write(base64.b64decode(data))
            self.focus_shot = f"shots/{base}-on.png and -off.png"
        return on != off

    def shot(self, what):
        self.shot_n += 1
        name = f"{self.shot_n:04d}-{re.sub(r'[^a-z0-9]+', '-', what.lower()).strip('-')[:50]}.png"
        os.makedirs(os.path.join(self.out, "shots"), exist_ok=True)
        self.p.screenshot(os.path.join(self.out, "shots", name))
        return name

    # ---- signing in ---------------------------------------------------------------------------------------------
    def values(self):
        """What a sign-in may fill or pass: user and password (--creds or WALK_USER/WALK_PASSWORD), server (WALK_SERVER)."""
        v = {"user": os.environ.get("WALK_USER"), "password": os.environ.get("WALK_PASSWORD"),
             "server": os.environ.get("WALK_SERVER")}
        if self.a.creds:   # a server guest's generated credentials (servers/setup_apps.py): {name: {user, password}}
            c = json.load(open(os.path.expanduser(self.a.creds)))[self.t.get("creds", self.t["name"])]
            v.update(user=c["user"], password=c["password"])
        return v

    @staticmethod
    def steps(s):
        """A sign-in is a list of steps; the short form (path, fields, submit, wait) is a load, a fill and a pause."""
        if "steps" in s:
            return s["steps"]
        return [{"load": s.get("path", "/")}, {"fill": s["fields"], "submit": s["submit"]}, {"sleep": float(s.get("wait", 3))}]

    def until(self, expr, timeout=60):
        end = time.time() + timeout
        while time.time() < end:
            try:
                if self.p.eval(expr):
                    return
            except (RuntimeError, OSError):
                pass
            time.sleep(0.5)
        raise SystemExit(f"crawl: signing in waited {timeout:g} s for {expr[:80]}")

    def sign_in(self):
        """Each step: load URL (relative to the start), wait JS (until true), fill {selector: value} [submit SEL],
        eval JS (with {user}, {password}, {server} as JSON strings), sleep S, reconnect (the app replaced its page).
        Values never reach the report."""
        s = self.t.get("signin")
        if not s:
            return
        v = None
        for st in self.steps(s):
            if "load" in st:
                self.load(urllib.parse.urljoin(self.t["start"], st["load"]))
            if "wait" in st:
                self.until(st["wait"], float(st.get("timeout", 60)))
            if "fill" in st:
                v = v or self.values()
                for sel, what in st["fill"].items():
                    val = v.get(what)
                    if val is None:
                        raise SystemExit(f"crawl: no {what} for the sign-in's {sel} (--creds, or WALK_USER, WALK_PASSWORD, WALK_SERVER)")
                    ok = self.p.eval(f"""(() => {{ const e = document.querySelector({json.dumps(sel)}); if (!e) return false;
                      e.focus(); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                      set.call(e, {json.dumps(val)}); e.dispatchEvent(new Event('input', {{bubbles: true}}));
                      e.dispatchEvent(new Event('change', {{bubbles: true}})); return true; }})()""")
                    if not ok:
                        raise SystemExit(f"crawl: no {sel} on the sign-in page")
                if st.get("submit"):
                    self.p.eval(f"""(() => {{ const e = document.querySelector({json.dumps(st['submit'])});
                      if (e && e.requestSubmit) e.requestSubmit(); else if (e) e.click(); return !!e; }})()""")
            if "eval" in st:
                v = v or self.values()
                expr = st["eval"]
                for k in ("user", "password", "server"):
                    if "{" + k + "}" in expr:
                        if v.get(k) is None:
                            raise SystemExit(f"crawl: no {k} for the sign-in (--creds, or WALK_USER, WALK_PASSWORD, WALK_SERVER)")
                        expr = expr.replace("{" + k + "}", json.dumps(v[k]))
                try:
                    self.p.eval(expr, 60)
                except RuntimeError:
                    raise SystemExit("crawl: a sign-in step's script failed") from None   # its text may hold a value
            if "sleep" in st:
                time.sleep(float(st["sleep"]))
            if st.get("reconnect"):
                for _ in range(60):
                    try:
                        self.p.connect()
                        break
                    except (OSError, ConnectionError, StopIteration):
                        time.sleep(1)
                for d in ("Page", "Runtime", "Network"):
                    self.p.send(f"{d}.enable")
                self.p.send("Emulation.setFocusEmulationEnabled", {"enabled": True})
        if s.get("done") and not re.search(s["done"], self.route(self.href())):
            raise SystemExit(f"crawl: signing in did not reach {s['done']} (at {self.route(self.href())})")

    def trial(self, how, here, c, el, pos, screens, queue, note, errors):
        """One control from a fresh load of its screen: press it, record what happened, come back."""
        sc = screens[here]
        if how in SPATIAL:
            self.fresh(how, sc["url"])
        else:
            self.load(sc["url"])
        dialogs = self.p.eval(DIALOG_JS)
        before = {x["key"] for x in (self.p.eval(CONTROLS_JS) or [])} if how == "mouse" else None
        if how in SPATIAL:
            for attempt in (1, 2):   # a second fresh load when the presses didn't lead there (a slow first focus)
                if attempt == 2:
                    self.fresh(how, sc["url"])
                for step in pos[c["key"]]:
                    self.move(how, step)
                if self.p.eval(ACTIVE_KEY_JS) == c["key"]:
                    break
            else:
                el["outcome"] = "gone"
                return
            self.activate(how)
        elif how == "mouse":
            if not self.click(c["key"]):
                el["outcome"] = "gone"
                return
        else:
            self.p.eval("document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0)")
            for _ in range(pos[c["key"]] + 1):
                self.key("Tab")
                if self.p.eval(ACTIVE_KEY_JS) == c["key"]:
                    break
            else:
                el["outcome"] = "gone"
                return
            self.key("Enter")
        self.wait()
        errors(here)
        to = self.route(self.href())
        if to != here:
            el["outcome"], el["to"] = "navigates", to
            if to not in screens and not any(q[0] == to for q in queue):
                queue.append((to, self.href(), f"{here} → {c['label'] or c['key']} ({how})"))
            if how in SPATIAL:   # the input's own Back (the pad's B, the TV layout's back key), not the browser's
                self.back(how)
            else:
                self.p.eval("history.back()")
                self.wait()
            el["back_ok"] = self.route(self.href()) == here
            if not el["back_ok"]:
                note("back-fails", here, c["key"], f"{c['label']}: Back went to {self.route(self.href())}")
        elif self.p.eval(DIALOG_JS) > dialogs:
            el["outcome"] = "dialog"
            self.shot(f"{how}-{here}-{c['label'] or 'dialog'}")
            if how in SPATIAL:
                self.back(how)
            else:
                self.key("Escape")
                self.wait(0.5)
            el["escape_ok"] = self.p.eval(DIALOG_JS) <= dialogs
            if not el["escape_ok"]:
                note("dialog-keeps-escape", here, c["key"], c["label"], "info")
        else:
            el["outcome"] = "stays"
            if how == "mouse" and before is not None:   # a menu or popover opened in place: try what it shows
                self.menu(here, c, el, before, screens, queue, note, errors)

    def menu(self, here, c, el, before, screens, queue, note, errors, limit=8):
        """The controls a press showed without leaving the screen (a popover menu): each from a fresh load and
        the same press, so routes behind a menu (a user menu's preferences) are found."""
        new = [x for x in (self.p.eval(CONTROLS_JS) or []) if x["key"] not in before and not self.danger.search(x["label"])
               and not x["download"] and x["target"] != "_blank"
               and (not x["href"] or x["href"].startswith(self.origin) or x["href"].startswith("javascript:"))]
        if not new:
            return
        el["outcome"], el["opened"] = "opens", [x["label"] for x in new[:limit]]
        for x in new[:limit]:
            self.load(screens[here]["url"])
            if not self.click(c["key"]):
                return
            self.wait()
            if not self.click(x["key"]):
                continue
            self.wait()
            errors(here)
            to = self.route(self.href())
            if to != here and to not in screens and not any(q[0] == to for q in queue):
                queue.append((to, self.href(), f"{here} → {c['label'] or c['key']} → {x['label'] or x['key']} (mouse)"))

    # ---- a walk -------------------------------------------------------------------------------------------------
    def walk(self, how):
        t0 = time.time()
        budget = self.a.budget_min * 60
        start = self.t["start"]
        screens = {}
        queue = [(self.route(start), start, "start")]
        findings = []
        seen_err = set()
        self.p.events.clear()

        def note(kind, screen, element="", detail="", severity="warn"):
            findings.append({"input": how, "kind": kind, "screen": screen, "element": element, "detail": detail,
                             "severity": severity})

        def errors(screen):
            for e in self.p.events:
                if e["method"] == "Runtime.exceptionThrown":
                    d = e["params"]["exceptionDetails"]
                    text = (d.get("exception", {}).get("description") or d.get("text", "")).split("\n")[0][:200]
                    if text not in seen_err:
                        seen_err.add(text)
                        note("js-error", screen, detail=text, severity="error")
                elif e["method"] == "Network.responseReceived":
                    r = e["params"]["response"]
                    if r["status"] >= 500 and r["url"].startswith(self.origin):
                        k = f"{r['status']} {self.route(r['url'])}"
                        if k not in seen_err:
                            seen_err.add(k)
                            note("http-error", screen, detail=k, severity="error")
            self.p.events.clear()

        cfg = self.t.get(how, {}) if how in SPATIAL else {}   # the target's "pad" or "arrows" block
        if cfg.get("setup"):   # e.g. the interface's TV layout, where the D-pad and the arrows move focus
            self.load(start)
            self.p.eval(cfg["setup"])
            self.wait(float(cfg.get("setup_wait", 5)))   # a setup may reload the page
        try:
            return self._walk(how, t0, budget, start, screens, queue, findings, note, errors)
        finally:
            if cfg.get("teardown"):
                self.load(start)
                self.p.eval(cfg["teardown"])
                self.wait(float(cfg.get("setup_wait", 5)))

    def _walk(self, how, t0, budget, start, screens, queue, findings, note, errors):
        while queue:
            if time.time() - t0 > budget:
                break
            route, url, by = queue.pop(0)
            if route in screens:
                continue
            self.load(url)
            errors(route)
            here = self.route(self.href())
            if here != route and here in screens:      # it redirects to a screen already walked
                continue
            sc = screens[here] = {"url": self.href(), "reached_by": by, "shot": self.shot(f"{how}-{here}"),
                                  "elements": {}, "walked": False}
            controls = self.p.eval(CONTROLS_JS) or []
            if how in SPATIAL:
                paths = self.pad_map(sc["url"], t0, budget, how)
                if how == "arrows":
                    for k, ok in self.seen_focus.items():
                        if ok is False:
                            c = next((c for c in controls if c["key"] == k), None)
                            note("focus-invisible", here, k, f"{c['label'] if c else ''} ({self.focus_shots.get(k, 'no crop')})")
                    if len(paths) <= 1 and controls:
                        note("arrows-no-response", here, detail="the arrow keys moved focus nowhere", severity="error")
                    for c in controls:
                        if c["key"] not in paths and not self.danger.search(c["label"]):
                            note("arrows-skips", here, c["key"], c["label"], "info")
                elif not self.pad_seen:
                    note("pad-unseen", here, detail="the page's Gamepad API shows no pad: is it in a window, and can the walker read /dev/input?", severity="error")
                elif len(paths) <= 1 and controls:
                    note("pad-no-response", here, detail="the page sees the pad, but the D-pad moved focus nowhere", severity="error")
                if how == "pad":
                    for c in controls:
                        if c["key"] not in paths and not self.danger.search(c["label"]):
                            note("pad-skips", here, c["key"], c["label"], "info")
                controls = [c for c in controls if c["key"] in paths]
                pos = paths
            elif how == "keys":
                order, seen = self.tab_order()
                for k in order:
                    if seen.get(k) is False:
                        c = next((c for c in controls if c["key"] == k), {"label": self.labels.get(k, "")})
                        note("focus-invisible", here, k, f"{c['label']} ({self.focus_shots.get(k, 'no crop')})")
                for c in controls:
                    if c["tabbable"] and c["key"] not in seen and not self.danger.search(c["label"]):
                        note("tab-skips", here, c["key"], c["label"], "info")
                controls = [c for c in controls if c["key"] in seen]
                pos = {k: i for i, k in enumerate(order)}
                controls.sort(key=lambda c: pos[c["key"]])
            tried = {}
            for c in controls:
                if time.time() - t0 > budget:
                    break
                el = sc["elements"][c["key"]] = {"label": c["label"], "kind": c["kind"]}
                if self.danger.search(c["label"]):
                    el["outcome"] = "skipped: danger"
                    continue
                if c["download"] or c["target"] == "_blank":
                    el["outcome"] = "skipped: download or new tab"
                    continue
                if c["href"] and not c["href"].startswith(self.origin) and not c["href"].startswith("javascript:"):
                    el["outcome"] = "skipped: another site"
                    continue
                if tried.get(c["kind"], 0) >= self.a.per_kind:
                    el["outcome"] = "sampled"
                    continue
                tried[c["kind"]] = tried.get(c["kind"], 0) + 1
                try:
                    self.trial(how, here, c, el, pos if how != "mouse" else None, screens, queue, note, errors)
                except (RuntimeError, OSError) as e:   # a hung page: note it, and the next try loads afresh
                    el["outcome"] = f"error: {e}"[:120]
                    note("page-hangs", here, c["key"], f"{c['label']}: {e}"[:200], "error")
                    self.p.events.clear()
            else:
                sc["walked"] = True
        complete = not queue and all(s["walked"] for s in screens.values())
        for r in self.t.get("required", []):
            if not any(re.fullmatch(r, s) for s in screens):
                note("required-missing", r, severity="error")
        return {"input": how, "complete": complete, "seconds": round(time.time() - t0),
                "queue_left": [q[0] for q in queue], "screens": screens, "findings": findings}


def judge(findings, rules):
    for f in findings:
        for r in rules:
            if all(re.search(r[k], str(f.get(k, ""))) for k in ("input", "kind", "screen", "element", "detail") if k in r):
                f["judged"] = r.get("why", "judged")
                break


def markdown(rep):
    lines = [f"# Walk: {rep['target']}", "", f"Start {rep['start']}, {rep['when']}.", ""]
    lines += ["| Input | Complete | Screens | Controls tried | Findings (not judged) | Time |", "| --- | --- | --- | --- | --- | --- |"]
    for w in rep["walks"]:
        tried = sum(1 for s in w["screens"].values() for e in s["elements"].values() if e.get("outcome") in ("navigates", "dialog", "stays", "opens"))
        open_ = [f for f in w["findings"] if "judged" not in f]
        lines.append(f"| {w['input']} | {'yes' if w['complete'] else 'no (budget)'} | {len(w['screens'])} | {tried} | "
                     f"{len(open_)} ({len(w['findings'])}) | {w['seconds']} s |")
    for w in rep["walks"]:
        lines += ["", f"## {w['input']}", "", "Screens: " + ", ".join(f"`{s}`" for s in w["screens"]), ""]
        for f in w["findings"]:
            lines.append(f"- {f['severity']} {f['kind']} on `{f['screen']}`{' ' + f['element'] if f['element'] else ''}"
                         f"{': ' + f['detail'] if f['detail'] else ''}{' — judged: ' + f['judged'] if 'judged' in f else ''}")
    return "\n".join(lines) + "\n"


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("target")
    ap.add_argument("--out", required=True)
    ap.add_argument("--launch", help="a Chromium to start headless (default: chromium on PATH)")
    ap.add_argument("--cdp", type=int, help="the debugging port of a browser or app already running")
    ap.add_argument("--input", help="mouse, keys, arrows, pad (pad needs --pad-control); default: the target's \"inputs\", else mouse,keys")
    ap.add_argument("--pad-control", help="the control FIFO of a uinput pad (kit/pad.py PROFILE --control FIFO)")
    ap.add_argument("--headful", action="store_true", help="start Chromium with a window (a pad needs one; DISPLAY must be set)")
    ap.add_argument("--budget-min", type=float, default=20)
    ap.add_argument("--per-kind", type=int, default=3)
    ap.add_argument("--judged")
    ap.add_argument("--creds", help="a JSON file of generated credentials by server name (target's creds key)")
    ap.add_argument("--size", default="1280,800")
    ap.add_argument("--page", help="with --cdp: the page target whose URL contains this (default: the target's page, or the first)")
    a = ap.parse_args()
    target = json.load(open(a.target))
    if os.environ.get("WALK_START"):
        target["start"] = os.environ["WALK_START"]
    elif os.environ.get("WALK_ORIGIN"):   # the server's resolved port: the target's start, on this origin
        u = urllib.parse.urlparse(target["start"])
        target["start"] = os.environ["WALK_ORIGIN"].rstrip("/") + urllib.parse.urlunparse(("", "", u.path, u.params, u.query, u.fragment))
    inputs = [x for x in (a.input or target.get("inputs", "mouse,keys")).split(",") if x]
    if not set(inputs) <= {"mouse", "keys", "arrows", "pad"}:
        ap.error("--input takes mouse, keys, arrows and pad")
    if "pad" in inputs and not a.pad_control:
        ap.error("--input pad needs --pad-control FIFO (kit/pad.py PROFILE --control FIFO)")
    os.makedirs(a.out, exist_ok=True)
    proc, profile = None, None
    port = a.cdp
    if not port:
        port = free_port()
        profile = tempfile.mkdtemp(prefix="walk-profile-")
        browser = a.launch or shutil.which("chromium") or shutil.which("chromium-browser")
        if not browser:
            raise SystemExit("crawl: no Chromium (install chromium in the guest, or pass --launch PATH)")
        proc = subprocess.Popen([browser, *([] if a.headful else ["--headless=new"]), f"--remote-debugging-port={port}", f"--user-data-dir={profile}",
                                 "--no-first-run", "--no-default-browser-check", f"--window-size={a.size}",
                                 "--disable-extensions", "--disable-sync", "about:blank"],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                page = cdp.Page(port, match=a.page or target.get("page"))
                break
            except (OSError, ConnectionError):
                time.sleep(0.5)
        else:
            raise SystemExit(f"crawl: no browser on debugging port {port}")
        for d in ("Page", "Runtime", "Network"):
            page.send(f"{d}.enable")
        page.send("Emulation.setFocusEmulationEnabled", {"enabled": True})   # focused, as a person's window is (no window manager on Xvfb)
        w, h = (int(x) for x in a.size.split(","))
        page.send("Emulation.setDeviceMetricsOverride", {"width": w, "height": h, "deviceScaleFactor": 1, "mobile": False})
        relative = target["start"]
        if not re.match(r"^[a-z][a-z0-9+.-]*:", relative):   # an app's own page: start from where it is
            target["start"] = urllib.parse.urljoin(page.eval("location.href"), relative)
        else:
            relative = None
        walker = Walker(page, target, a.out, a)
        walker.sign_in()
        if relative:   # where the app is after sign-in (its first page may be one it can't navigate back to, as qrc:)
            target["start"] = urllib.parse.urljoin(walker.href(), relative)
        walker.origin = "{0.scheme}://{0.netloc}".format(urllib.parse.urlparse(walker.href()))
        rep = {"target": target["name"], "start": walker.route(target["start"]), "when": time.strftime("%Y-%m-%d %H:%M"),
               "walks": [walker.walk(how) for how in inputs]}
    finally:
        if proc:
            proc.terminate()
            proc.wait(10)
            shutil.rmtree(profile, ignore_errors=True)
    rules = json.load(open(a.judged)) if a.judged else []
    for wk in rep["walks"]:
        judge(wk["findings"], [r for r in rules if r.get("target", target["name"]) in ("*", target["name"])])
    json.dump(rep, open(os.path.join(a.out, "report.json"), "w"), indent=1)
    open(os.path.join(a.out, "report.md"), "w").write(markdown(rep))
    for wk in rep["walks"]:
        open_ = [f for f in wk["findings"] if "judged" not in f]
        print(f"walk: {wk['input']:5} {'complete' if wk['complete'] else 'NOT complete'}: {len(wk['screens'])} screens, "
              f"{len(open_)} findings not judged ({len(wk['findings'])} in all), {wk['seconds']} s")
    ok = all(w["complete"] for w in rep["walks"]) and not any(f["kind"] == "required-missing" for w in rep["walks"] for f in w["findings"])
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
