"""Unit tests for the crawler's pure parts: routes, judged rules, the Markdown report. python3 -m unittest discover -s walk"""
import argparse, json, os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import crawl  # noqa: E402

TARGET = {"name": "t", "start": "http://127.0.0.1:8080/", "routes": [["/\\d+(?=/|$)", "/:id"]]}


class Routes(unittest.TestCase):
    def setUp(self):
        self.w = crawl.Walker(None, TARGET, "/tmp", argparse.Namespace(per_kind=3, budget_min=1))

    def test_ids_and_queries(self):
        self.assertEqual(self.w.route("http://127.0.0.1:8080/rom/42?tab=details"), "/rom/:id")
        self.assertEqual(self.w.route("http://127.0.0.1:8080/rom/42/ejs"), "/rom/:id/ejs")
        self.assertEqual(self.w.route("http://127.0.0.1:8080/"), "/")
        self.assertEqual(self.w.route("http://h/app#/item/7?x=1"), "/app#/item/:id")

    def test_danger(self):
        for label in ("Delete", "Log out", "Scan library", "Save", "Add to favorites"):
            self.assertTrue(self.w.danger.search(label), label)
        for label in ("Platforms", "Play", "Details"):
            self.assertFalse(self.w.danger.search(label), label)


class SignIn(unittest.TestCase):
    def test_short_form_is_steps(self):
        st = crawl.Walker.steps({"path": "/login", "fields": {"#u": "user"}, "submit": "button"})
        self.assertEqual(st, [{"load": "/login"}, {"fill": {"#u": "user"}, "submit": "button"}, {"sleep": 3.0}])

    def test_steps_kept(self):
        self.assertEqual(crawl.Walker.steps({"steps": [{"reconnect": True}]}), [{"reconnect": True}])

    def test_hash_routes(self):
        w = crawl.Walker(None, {"name": "a", "start": "qrc:/index.html#/home", "routes": [["^[^#]*#", "#"]]}, "/tmp",
                         argparse.Namespace(per_kind=3, budget_min=1))
        self.assertEqual(w.route("http://h:8096/web/index.html#/details?id=ab12"), "#/details")
        self.assertEqual(w.route("qrc:/index.html#/home"), "#/home")

    def test_targets_parse(self):
        d = os.path.join(os.path.dirname(os.path.abspath(__file__)), "targets")
        for f in os.listdir(d):
            t = json.load(open(os.path.join(d, f)))
            self.assertTrue(t["name"] and t["start"] and t["required"], f)
            crawl.Walker(None, t, "/tmp", argparse.Namespace(per_kind=3, budget_min=1))
            self.assertLessEqual(set(t.get("inputs", "mouse,keys").split(",")), {"mouse", "keys", "arrows", "pad"}, f)
            for k in ("activate", "back"):
                self.assertIn(t.get("arrows", {}).get(k, "Enter" if k == "activate" else "Escape"), crawl.KEYS, f)

    def test_ways(self):
        e = {("a", "right"): "b", ("b", "right"): "c", ("c", "down"): "d", ("b", "left"): "a", ("d", "up"): None}
        w = crawl.Walker.ways(e, "a")
        self.assertEqual(w, {"a": [], "b": ["right"], "c": ["right", "right"], "d": ["right", "right", "down"]})
        self.assertEqual(crawl.Walker.ways(e, "d"), {"d": []})

    def test_arrow_keys(self):
        self.assertEqual(set(crawl.ARROWS), set(crawl.DIRS))
        self.assertTrue(all(k in crawl.KEYS for k in crawl.ARROWS.values()))


class Settle(unittest.TestCase):
    """After an arrow press on a scrolling screen, focus is read only once the scroll stops (IceFin's Live TV guide)."""
    class Page:
        def __init__(self, href, motions):
            self.href, self.motions, self.reads = href, list(motions), 0
        def eval(self, js):
            if js == crawl.MOTION_JS:
                self.reads += 1
                return self.motions.pop(0) if len(self.motions) > 1 else self.motions[0]
            return self.href

    def walker(self, page, arrows):
        return crawl.Walker(page, {"name": "a", "start": "#/home", "routes": [["^[^#]*#", "#"]], "arrows": arrows}, "/tmp",
                            argparse.Namespace(per_kind=3, budget_min=1))

    def test_scrolling_screens(self):
        w = self.walker(self.Page("qrc:/index.html#/livetv?x=1", ["a"]), {"scrolling": "#/livetv"})
        self.assertTrue(w.scrolling())
        w.p.href = "qrc:/index.html#/home"
        self.assertFalse(w.scrolling())
        self.assertFalse(self.walker(self.Page("qrc:/i.html#/livetv", ["a"]), {}).scrolling())

    def test_waits_until_still(self):
        page = self.Page("#/livetv", ["[0,0,10,100]", "[0,0,10,60]", "[0,0,10,20]", "[0,0,10,20]", "[0,0,10,20]"])
        self.assertTrue(self.walker(page, {"scrolling": "#/livetv"}).motion_settles(timeout=5))
        self.assertEqual(page.reads, 5)

    def test_gives_up(self):
        page = self.Page("#/livetv", [str(i) for i in range(1000)])
        self.assertFalse(self.walker(page, {}).motion_settles(timeout=0.35))


class Judged(unittest.TestCase):
    def test_first_matching_rule(self):
        fs = [{"input": "mouse", "kind": "back-fails", "screen": "/rom/:id/ejs", "element": "a", "detail": "Home"},
              {"input": "keys", "kind": "focus-invisible", "screen": "/", "element": "b", "detail": ""}]
        crawl.judge(fs, [{"kind": "back-fails", "screen": "/ejs$", "why": "the emulator replaces history"}])
        self.assertEqual(fs[0]["judged"], "the emulator replaces history")
        self.assertNotIn("judged", fs[1])


class Report(unittest.TestCase):
    def test_markdown(self):
        rep = {"target": "t", "start": "/", "when": "now", "walks": [{"input": "mouse", "complete": True, "seconds": 3,
               "screens": {"/": {"elements": {"a": {"outcome": "navigates"}, "b": {"outcome": "sampled"}}}},
               "findings": [{"severity": "warn", "kind": "back-fails", "screen": "/", "element": "a", "detail": "x", "judged": "ok"}]}]}
        md = crawl.markdown(rep)
        self.assertIn("| mouse | yes | 1 | 1 | 0 (1) | 3 s |", md)
        self.assertIn("judged: ok", md)


if __name__ == "__main__":
    unittest.main()
