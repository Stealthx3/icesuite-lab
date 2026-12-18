"""cdp.py — a small Chrome DevTools Protocol client for the QA crawler. Python 3 stdlib only.

A browser (Chromium, or an app's embedded Chromium) started with --remote-debugging-port=PORT is driven over one
page's websocket: commands with their results, and the events the crawler watches (exceptions, HTTP responses).
"""
import base64, json, os, socket, struct, time, urllib.request


class WebSocket:
    """A websocket client for DevTools on a lab guest's loopback: text frames, continuation, ping, close."""

    def __init__(self, url, timeout=30):
        assert url.startswith("ws://"), url
        hostport, _, path = url[5:].partition("/")
        host, _, port = hostport.partition(":")
        self.sock = socket.create_connection((host, int(port or 80)), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                           f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        self.pending = b""
        while b"\r\n\r\n" not in self.pending:
            self.pending += self._read()
        head, self.pending = self.pending.split(b"\r\n\r\n", 1)
        if not head.startswith(b"HTTP/1.1 101"):
            raise ConnectionError(f"no websocket upgrade: {head.splitlines()[0]!r}")

    def _read(self):
        b = self.sock.recv(65536)
        if not b:
            raise ConnectionError("the browser closed the connection")
        return b

    def _take(self, n):
        while len(self.pending) < n:
            self.pending += self._read()
        out, self.pending = self.pending[:n], self.pending[n:]
        return out

    def _frame(self, op, data):
        mask = os.urandom(4)
        n = len(data)
        head = bytes([0x80 | op]) + (bytes([0x80 | n]) if n < 126 else
                                     struct.pack("!BH", 0x80 | 126, n) if n < 65536 else struct.pack("!BQ", 0x80 | 127, n))
        self.sock.sendall(head + mask + bytes(c ^ mask[i % 4] for i, c in enumerate(data)))

    def send(self, text):
        self._frame(0x1, text.encode())

    def recv(self):
        message = b""
        while True:
            b0, b1 = self._take(2)
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack("!H", self._take(2))[0]
            elif n == 127:
                n = struct.unpack("!Q", self._take(8))[0]
            data = self._take(n)
            op = b0 & 0x0F
            if op == 0x9:                       # ping
                self._frame(0xA, data)
            elif op == 0x8:
                raise ConnectionError("the browser closed the websocket")
            elif op in (0x0, 0x1, 0x2):
                message += data
                if b0 & 0x80:
                    return message.decode()

    def settimeout(self, t):
        self.sock.settimeout(t)


class Page:
    """One page target. send() returns the command's result; events seen meanwhile go to self.events."""

    def __init__(self, port, host="127.0.0.1", match=None):
        self.port, self.host, self.match = port, host, match
        self.ids = iter(range(1, 1 << 31))
        self.events = []
        self.ws = None
        self.connect()

    def connect(self):
        """(Re)attach to the first page target whose URL contains match: an app's embedded Chromium may replace
        its page when it moves to another origin (IceFin Player's connect screen to its server's web UI)."""
        targets = json.load(urllib.request.urlopen(f"http://{self.host}:{self.port}/json/list", timeout=10))
        page = next((t for t in targets if t.get("type") == "page" and (not self.match or self.match in t.get("url", ""))), None)
        if page is None:
            raise OSError(f"no page target{' with ' + self.match if self.match else ''} on :{self.port}")
        if self.ws:
            try:
                self.ws.sock.close()
            except OSError:
                pass
        self.ws = WebSocket(page["webSocketDebuggerUrl"])

    def send(self, method, params=None, timeout=30):
        i = next(self.ids)
        self.ws.send(json.dumps({"id": i, "method": method, "params": params or {}}))
        self.ws.settimeout(timeout)
        while True:
            m = json.loads(self.ws.recv())
            if m.get("id") == i:
                if "error" in m:
                    raise RuntimeError(f"{method}: {m['error'].get('message')}")
                return m.get("result", {})
            self._event(m)

    def _event(self, m):
        if "method" not in m:
            return
        self.events.append(m)
        if m["method"] == "Page.javascriptDialogOpening":   # a dialog would hold the page: leave on beforeunload,
            accept = m["params"].get("type") == "beforeunload"   # cancel an alert, confirm or prompt
            self.ws.send(json.dumps({"id": next(self.ids), "method": "Page.handleJavaScriptDialog", "params": {"accept": accept}}))

    def pump(self, seconds):
        """Collect events for a while (the page settles)."""
        end = time.time() + seconds
        while (left := end - time.time()) > 0:
            self.ws.settimeout(left)
            try:
                m = json.loads(self.ws.recv())
            except (socket.timeout, TimeoutError):
                break
            self._event(m)

    def eval(self, expr, timeout=30):
        r = self.send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True}, timeout)
        if "exceptionDetails" in r:
            raise RuntimeError(f"page script failed: {r['exceptionDetails'].get('text')}")
        return r.get("result", {}).get("value")

    def screenshot(self, path):
        data = self.send("Page.captureScreenshot", {"format": "png"})["data"]
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))
