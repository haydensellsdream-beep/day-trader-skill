"""The app server: demo mode runs the whole TSLA trade from the fixtures."""

import json
import os
import shutil
import tempfile
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer

from _load import load

server = load("app", "server")


class AppServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ws = tempfile.mkdtemp()
        cls.demo_dir = tempfile.mkdtemp()
        server.DEMO_DIR = cls.demo_dir
        cls.app = server.App(cls.ws)
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), server.make_handler(cls.app))
        cls.base = "http://127.0.0.1:%d" % cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.post("mode", {"demo": True})

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        shutil.rmtree(cls.ws, ignore_errors=True)
        shutil.rmtree(cls.demo_dir, ignore_errors=True)

    @classmethod
    def post(cls, path, body=None):
        req = urllib.request.Request(cls.base + "/api/" + path, data=json.dumps(body or {}).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            return json.loads(e.read())

    def test_page_is_served(self):
        with urllib.request.urlopen(self.base + "/", timeout=10) as r:
            self.assertIn(b"Day Trader", r.read())
        with self.assertRaises(urllib.error.HTTPError):
            urllib.request.urlopen(self.base + "/../server.py", timeout=10)

    def test_the_tsla_trade_end_to_end(self):
        entry = self.post("entry", {"symbol": "TSLA"})
        self.assertEqual(entry["data"]["status"], "triggered")
        plan = self.post("exit", {"stop": "or-mid", "target": "1R"})["data"]
        self.assertEqual((plan["stop"], plan["target"]), (358.32, 370.04))
        mc = self.post("timemachine", {})["data"]["mc"]
        self.assertEqual((mc["p_target"], mc["p_stop"]), (0.2938, 0.2548))
        self.assertEqual(self.post("budget", {})["data"]["sizing"]["qty"], 8)
        self.assertEqual(self.post("risk", {})["data"]["results"][0]["verdict"], "PASS")
        ticket = self.post("ticket", {})["data"][0]
        self.assertTrue(ticket["ready"])
        self.assertTrue(ticket["paper"])
        # the real workspace was never touched
        self.assertFalse(os.path.exists(os.path.join(self.ws, "trader", "plan.json")))

    def test_scan_finds_tsla(self):
        hits = self.post("scan", {"mode": "orb"})["data"]["hits"]
        self.assertIn("TSLA", [h["symbol"] for h in hits])

    def test_bad_input_is_refused(self):
        self.assertIn("ticker", self.post("entry", {"symbol": "rm -rf /"})["error"])
        self.assertIn("Demo mode", self.post("entry", {"symbol": "AAPL"})["error"])
        self.assertIn("stop", self.post("exit", {"stop": "; ls"})["error"])

    def test_no_order_endpoint_exists(self):
        for path in server.ROUTES:
            self.assertNotIn("approve", path)
            self.assertNotIn("place", path)


if __name__ == "__main__":
    unittest.main()
