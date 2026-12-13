#!/usr/bin/env python3
"""The Day Trader app: a local web app over the 11 trader-* tools.

    python3 app/server.py                 # opens http://127.0.0.1:8765
    python3 app/server.py --port 9000 --workspace ~/trading --no-browser

Standard library only, like the tools. The server only listens on this
computer (127.0.0.1). It runs the same scripts the skills run, with --json,
inside a workspace folder, so everything still lands in <workspace>/trader/
and the skills and the app share one set of files.

Demo mode replays the real TSLA session of Monday October 19 2026 from the
test fixtures, with the clock pinned at 10:15 AM New York time. It keeps its
own workspace (app/.demo/) so it never touches your real files.

The app never places an order and never asks for brokerage keys. The last
step shows the order ticket; placing it is up to you.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

APP = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(APP)
FIX = os.path.join(ROOT, "tests", "fixtures")
STATIC = os.path.join(APP, "static")
DEMO_DIR = os.path.join(APP, ".demo")
DEMO_NOW = "2026-10-19 10:15"
DEMO_UA = "Day Trader demo demo@example.com"
TIMEOUT = 600

SCRIPTS = {
    "scan": "trader-scanner/scan.py",
    "news": "trader-news/news.py",
    "entry": "trader-entry/entry.py",
    "exit": "trader-exit/exit.py",
    "tm": "trader-timemachine/timemachine.py",
    "budget": "trader-budget/size.py",
    "risk": "trader-risk/check.py",
    "broker": "trader-broker/ticket.py",
    "alerts": "trader-alerts/alerts.py",
    "analyst": "trader-analyst/facts.py",
    "pelosi": "trader-pelosi/ptr.py",
}

# Demo-mode fixtures, per tool. Only these tickers have data in demo mode.
DEMO = {
    "orb": os.path.join(FIX, "trader-scanner", "wall5m-2026-10-19.json.gz"),
    "daily": os.path.join(FIX, "trader-scanner", "daily-spark-2026-10-19.json"),
    "news": os.path.join(FIX, "trader-news"),
    "entry": os.path.join(FIX, "trader-entry", "TSLA-2026-10-19-5m.json"),
    "tm": os.path.join(FIX, "trader-timemachine", "TSLA-60d5m.json.gz"),
    "quotes": os.path.join(FIX, "trader-alerts"),
    "analyst": os.path.join(FIX, "trader-analyst"),
    "pelosi": os.path.join(FIX, "trader-pelosi", "2026FD.zip"),
}
DEMO_TICKERS = {
    "entry": ["TSLA"], "tm": ["TSLA"], "news": ["TSLA", "AAPL", "KO"],
    "analyst": ["AAPL", "KO"], "quotes": ["TSLA", "AAPL", "AXP", "BAC", "GOOGL", "KO"],
}

SYMBOL = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
HHMM = re.compile(r"^\d{1,2}:\d{2}$")


class BadRequest(Exception):
    pass


class App:
    def __init__(self, workspace, demo=False):
        self.workspace = os.path.abspath(os.path.expanduser(workspace))
        self.demo = demo
        self.lock = threading.Lock()
        self.ensure(self.workspace)

    # ---- workspace -------------------------------------------------------
    @property
    def cwd(self):
        return DEMO_DIR if self.demo else self.workspace

    def ensure(self, base):
        tdir = os.path.join(base, "trader")
        os.makedirs(os.path.join(tdir, "state"), exist_ok=True)
        cfg = os.path.join(tdir, "config.json")
        if not os.path.exists(cfg):
            shutil.copy(os.path.join(ROOT, "trader-budget", "config.example.json"), cfg)

    def set_demo(self, on):
        self.demo = bool(on)
        if self.demo:
            if os.path.isdir(DEMO_DIR):
                shutil.rmtree(DEMO_DIR)
            self.ensure(DEMO_DIR)
        return self.state()

    def path(self, name):
        return os.path.join(self.cwd, "trader", name)

    def read(self, name, default=None):
        try:
            with open(self.path(name), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return default

    # ---- running a tool --------------------------------------------------
    def run(self, tool, args, want_json=True):
        argv = [sys.executable, os.path.join(ROOT, SCRIPTS[tool])] + [str(a) for a in args]
        env = dict(os.environ, PYTHONIOENCODING="utf-8")
        p = subprocess.run(argv, cwd=self.cwd, capture_output=True, text=True,
                           timeout=TIMEOUT, env=env)
        out = {"ok": p.returncode == 0, "code": p.returncode,
               "stderr": p.stderr.strip()[-4000:], "command": self.pretty(tool, args)}
        if want_json:
            try:
                out["data"] = json.loads(p.stdout) if p.stdout.strip() else None
            except ValueError:
                out["text"] = p.stdout[-20000:]
        else:
            out["text"] = p.stdout[-20000:]
        # Some tools exit non-zero to signal a result (risk BLOCK, no alert rang)
        # while still printing their JSON: that is an answer, not a failure.
        if not out["ok"] and out.get("data") is not None:
            out["ok"] = True
        if not out["ok"] and not out["stderr"]:
            out["stderr"] = (p.stdout or "the tool stopped without a message").strip()[-2000:]
        return out

    @staticmethod
    def pretty(tool, args):
        parts = ["python3", SCRIPTS[tool]]
        for a in args:
            a = str(a)
            parts.append(a if re.match(r"^[\w.:/@=,\-]+$", a) else json.dumps(a))
        return " ".join(parts).replace(FIX + os.sep, "tests/fixtures/")

    def now(self):
        return ["--now", DEMO_NOW] if self.demo else []

    def ua(self):
        if self.demo:
            return ["--user-agent", DEMO_UA]
        return []

    def demo_only(self, key, sym):
        if self.demo and sym not in DEMO_TICKERS[key]:
            raise BadRequest("Demo mode only has %s data for %s. Turn demo mode off to use live data."
                             % ({"entry": "intraday", "tm": "60-day", "news": "news",
                                 "analyst": "earnings", "quotes": "quote"}[key],
                                ", ".join(DEMO_TICKERS[key])))

    # ---- state -----------------------------------------------------------
    def state(self):
        files = {}
        for name in ("watchlist.json", "entry.json", "plan.json", "timemachine.json",
                     "orders.json", "state/risk.json", "alerts.json", "portfolio.json"):
            files[name] = os.path.exists(self.path(name))
        clock = self.run("alerts", ["clock", "--json"] + self.now())
        return {"demo": self.demo, "workspace": self.cwd, "demo_now": DEMO_NOW if self.demo else None,
                "clock": clock.get("data"), "files": files, "config": self.read("config.json", {}),
                "demo_tickers": DEMO_TICKERS if self.demo else None}

    # ---- endpoints -------------------------------------------------------
    def save_config(self, body):
        cfg = self.read("config.json", {})
        allowed = {
            "budget": float, "cash_buffer_pct": float, "max_position_pct": float,
            "max_order_usd": float, "min_order_usd": float, "max_loss_per_trade_usd": float,
            "max_daily_loss_usd": float, "max_trades_per_day": int, "max_orders_per_day": int,
            "min_reward_risk": float, "require_stop": bool, "no_entries_before": str,
            "no_entries_after": str, "flat_by": str, "fractional": bool, "paper": bool,
            "pdt_guard": bool, "sec_user_agent": str, "blocked": list,
        }
        for k, v in body.items():
            if k not in allowed:
                continue
            t = allowed[k]
            try:
                if t is bool:
                    cfg[k] = bool(v)
                elif t is list:
                    cfg[k] = [s for s in (clean_symbol(x, strict=False) for x in v) if s]
                elif t is str:
                    v = str(v).strip()
                    if k in ("no_entries_before", "no_entries_after", "flat_by") and not HHMM.match(v):
                        raise BadRequest("%s must look like 15:55" % k)
                    cfg[k] = v
                else:
                    cfg[k] = t(v)
            except (TypeError, ValueError):
                raise BadRequest("%s must be a number" % k)
        with open(self.path("config.json"), "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
            f.write("\n")
        return {"ok": True, "config": cfg}

    def scan(self, body):
        mode = body.get("mode", "orb")
        if mode not in ("orb", "daily"):
            raise BadRequest("mode must be orb or daily")
        args = [mode, "--json", "--show", "500"]
        syms = symbols(body.get("symbols"))
        if syms:
            args += ["--symbols", ",".join(syms)]
        if body.get("limit"):
            args += ["--limit", int(body["limit"])]
        if mode == "orb" and body.get("at"):
            if not HHMM.match(str(body["at"])):
                raise BadRequest("time must look like 10:15")
            args += ["--at", body["at"]]
        if self.demo:
            args += ["--offline", DEMO[mode], "--min-price", "0"]
            args += ["--now", DEMO_NOW if mode == "orb" else "2026-10-19 09:00"]
            if mode == "orb":
                args += ["--min-volume", "0"]
        elif not syms and not os.path.exists(self.path("universe.txt")):
            u = self.run("scan", ["universe", "--json"])
            if not u["ok"]:
                return u
        return self.run("scan", args)

    def news(self, body):
        syms = symbols(body.get("tickers"))
        hours = float(body.get("hours") or 24)
        args = ["--json", "--hours", hours] + self.ua()
        if syms:
            for s in syms:
                self.demo_only("news", s)
            args += ["--tickers"] + syms
        elif self.demo:
            args += ["--tickers", "TSLA"]
        if self.demo:
            args += ["--offline", DEMO["news"], "--now", "2026-10-19T14:15:00Z", "--dry-run", "--all"]
        return self.run("news", args)

    def entry(self, body):
        sym = clean_symbol(body.get("symbol"))
        self.demo_only("entry", sym)
        args = ["check", sym, "--json", "--write"]
        setup = body.get("setup") or "orb"
        if setup not in ("orb", "level"):
            raise BadRequest("setup must be orb or level")
        args += ["--setup", setup]
        if setup == "level":
            args += ["--level", number(body.get("level"), "level")]
        if body.get("or_minutes"):
            args += ["--or-minutes", int(body["or_minutes"])]
        if self.demo:
            args += ["--offline", DEMO["entry"]]
        return self.run("entry", args + self.now())

    def exit_plan(self, body):
        stop = str(body.get("stop") or "or-mid")
        target = str(body.get("target") or "2R")
        if not re.match(r"^(or-mid|or-low|(price|pct|atr):[0-9.]+)$", stop):
            raise BadRequest("stop must be or-mid, or-low, price:X, pct:X or atr:K")
        if not re.match(r"^([0-9.]+R|price:[0-9.]+)$", target):
            raise BadRequest("target must be like 2R, 1.5R or price:X")
        args = ["plan", "--json", "--write", "--stop", stop, "--target", target]
        if body.get("entry"):
            args += ["--entry", number(body["entry"], "entry")]
        if body.get("flat_by"):
            if not HHMM.match(str(body["flat_by"])):
                raise BadRequest("flat by must look like 15:55")
            args += ["--flat-by", body["flat_by"]]
        if self.demo and stop.startswith("atr:"):
            args += ["--offline", DEMO["entry"]]
        return self.run("exit", args + self.now())

    def timemachine(self, body):
        plan = self.read("plan.json")
        if not plan:
            raise BadRequest("Make a stop and target plan first.")
        self.demo_only("tm", plan.get("symbol"))
        args = ["run", "--json", "--write"]
        replays = int(body.get("replays") or 10000)
        args += ["--replays", max(100, min(replays, 50000))]
        if body.get("seed") not in (None, ""):
            args += ["--seed", int(body["seed"])]
        if self.demo:
            args += ["--offline", DEMO["tm"]]
        return self.run("tm", args + self.now())

    def budget(self, body):
        args = ["--json", "--write"]
        if body.get("budget"):
            args += ["--budget", number(body["budget"], "budget")]
        if body.get("limit"):
            args += ["--limit"]
        return self.run("budget", args + self.now())

    def risk(self, body):
        return self.run("risk", ["--json"] + self.now())

    def ticket(self, body):
        return self.run("broker", ["show", "--json"] + self.now())

    def plan_state(self, body):
        return {"ok": True, "data": {k: self.read(k + ".json") for k in
                                     ("entry", "plan", "timemachine", "orders")},
                "risk": self.read("state/risk.json")}

    def quotes(self, body):
        syms = symbols(body.get("symbols"))
        args = ["quote", "--json"]
        if syms:
            for s in syms:
                self.demo_only("quotes", s)
            args += syms
        args += ["--holdings"]
        if self.demo:
            args += ["--offline", DEMO["quotes"]]
        return self.run("alerts", args + self.now())

    def alerts_list(self, body):
        return {"ok": True, "data": {"rules": (self.read("alerts.json") or {}).get("rules", []),
                                     "state": self.read("state/alerts.json") or {}}}

    def alerts_add(self, body):
        args = ["add"]
        kind = body.get("kind")
        if kind == "from_plan":
            if not self.read("plan.json"):
                raise BadRequest("There is no trade plan yet.")
            args += ["--from-plan"]
        elif kind in ("above", "below", "pct"):
            args += ["--symbol", clean_symbol(body.get("symbol")), "--" + kind, number(body.get("value"), "value")]
        elif kind == "at":
            if not HHMM.match(str(body.get("value") or "")):
                raise BadRequest("time must look like 15:55")
            args += ["--at", body["value"]]
            if body.get("label"):
                args += ["--label", str(body["label"])[:80]]
        elif kind == "opening_bell":
            args += ["--opening-bell"]
        else:
            raise BadRequest("unknown alert kind")
        if body.get("note"):
            args += ["--note", str(body["note"])[:120]]
        return self.run("alerts", args, want_json=False)

    def alerts_check(self, body):
        args = ["check", "--json"]
        if self.demo:
            args += ["--offline", DEMO["quotes"]]
        return self.run("alerts", args + self.now())

    def alerts_reset(self, body):
        rid = str(body.get("id") or "")
        if not re.match(r"^[\w.\-:]+$", rid):
            raise BadRequest("bad rule id")
        return self.run("alerts", ["reset", rid], want_json=False)

    def analyst(self, body):
        sym = clean_symbol(body.get("ticker"))
        self.demo_only("analyst", sym)
        args = [sym, "--json", "--quarters", int(body.get("quarters") or 6)] + self.ua()
        if self.demo:
            args += ["--offline", DEMO["analyst"]]
        return self.run("analyst", args)

    def pelosi(self, body):
        member = str(body.get("member") or "pelosi").strip().lower()
        if not re.match(r"^[a-z' \-]{2,40}$", member):
            raise BadRequest("member must be a last name")
        args = ["index", "--json", "--member", member, "--limit", "100"]
        if self.demo:
            args += ["--offline", DEMO["pelosi"], "--year", "2026"]
        return self.run("pelosi", args)


def clean_symbol(s, strict=True):
    s = str(s or "").strip().upper()
    if not SYMBOL.match(s):
        if strict:
            raise BadRequest("'%s' does not look like a ticker" % s if s else "Enter a ticker.")
        return None
    return s


def symbols(v):
    if not v:
        return []
    if isinstance(v, str):
        v = re.split(r"[\s,]+", v)
    return [clean_symbol(x) for x in v if str(x).strip()]


def number(v, what):
    try:
        return float(v)
    except (TypeError, ValueError):
        raise BadRequest("%s must be a number" % what)


ROUTES = {
    "/api/state": lambda a, b: a.state(),
    "/api/mode": lambda a, b: a.set_demo(b.get("demo")),
    "/api/config": lambda a, b: a.save_config(b),
    "/api/scan": lambda a, b: a.scan(b),
    "/api/news": lambda a, b: a.news(b),
    "/api/entry": lambda a, b: a.entry(b),
    "/api/exit": lambda a, b: a.exit_plan(b),
    "/api/timemachine": lambda a, b: a.timemachine(b),
    "/api/budget": lambda a, b: a.budget(b),
    "/api/risk": lambda a, b: a.risk(b),
    "/api/ticket": lambda a, b: a.ticket(b),
    "/api/plan": lambda a, b: a.plan_state(b),
    "/api/quotes": lambda a, b: a.quotes(b),
    "/api/alerts/list": lambda a, b: a.alerts_list(b),
    "/api/alerts/add": lambda a, b: a.alerts_add(b),
    "/api/alerts/check": lambda a, b: a.alerts_check(b),
    "/api/alerts/reset": lambda a, b: a.alerts_reset(b),
    "/api/analyst": lambda a, b: a.analyst(b),
    "/api/pelosi": lambda a, b: a.pelosi(b),
}

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}


def make_handler(app):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            if os.environ.get("TRADER_APP_LOG"):
                super().log_message(fmt, *args)

        def send(self, code, body, ctype="application/json"):
            data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            path = urlparse(self.path).path
            if path.startswith("/api/"):
                return self.api(path, {})
            name = "index.html" if path in ("/", "") else path.lstrip("/")
            full = os.path.realpath(os.path.join(STATIC, name))
            if not full.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(full):
                return self.send(404, {"ok": False, "error": "not found"})
            with open(full, "rb") as f:
                self.send(200, f.read(), TYPES.get(os.path.splitext(full)[1], "application/octet-stream"))

        def do_POST(self):
            path = urlparse(self.path).path
            # Only same-origin pages may drive the tools.
            origin = self.headers.get("Origin")
            if origin and urlparse(origin).netloc != self.headers.get("Host"):
                return self.send(403, {"ok": False, "error": "cross-origin request refused"})
            n = int(self.headers.get("Content-Length") or 0)
            try:
                body = json.loads(self.rfile.read(n) or b"{}") if n else {}
            except ValueError:
                return self.send(400, {"ok": False, "error": "bad JSON"})
            self.api(path, body if isinstance(body, dict) else {})

        def api(self, path, body):
            fn = ROUTES.get(path)
            if not fn:
                return self.send(404, {"ok": False, "error": "no such endpoint"})
            try:
                with app.lock:
                    res = fn(app, body)
                self.send(200, res)
            except BadRequest as e:
                self.send(400, {"ok": False, "error": str(e)})
            except subprocess.TimeoutExpired:
                self.send(504, {"ok": False, "error": "the tool took too long"})
            except Exception as e:  # keep the app up, show the error
                self.send(500, {"ok": False, "error": "%s: %s" % (type(e).__name__, e)})

    return Handler


def main(argv=None):
    ap = argparse.ArgumentParser(description="The Day Trader app (local web app).")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--workspace", default=os.getcwd(),
                    help="folder whose trader/ subfolder holds your files (default: where you run it)")
    ap.add_argument("--demo", action="store_true", help="start in demo mode")
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args(argv)
    app = App(a.workspace)
    if a.demo:
        app.set_demo(True)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), make_handler(app))
    url = "http://127.0.0.1:%d/" % a.port
    print("The Day Trader app is running at %s" % url)
    print("Your files: %s" % os.path.join(app.workspace, "trader"))
    print("Press Ctrl+C to stop.")
    if not a.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
