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
