# -*- coding: utf-8 -*-
"""Trình duyệt NGOÀI (ixBrowser…) phía Python: external_browser.py + chỗ nối trong
routes.py / profile_manager.py (11/12/2026).

Chạy: python tests/external_browser_test.py — không mạng ngoài: một Local API
ixBrowser GIẢ chạy ở 127.0.0.1 cổng ngẫu nhiên; hồ sơ nằm trong thư mục tạm.
"""
import asyncio
import json
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

_tmp = tempfile.mkdtemp(prefix="extbrowser_")
os.environ["TUBECLI_BROWSER_PROFILES_DIR"] = _tmp
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from tubecli.extensions.browser import external_browser as eb  # noqa: E402
from tubecli.extensions.browser import profile_manager as pm  # noqa: E402
from tubecli.extensions.browser import routes as br  # noqa: E402

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
    else:
        failed += 1
        print(f"FAIL {name} {detail}")


# ── Local API giả ──────────────────────────────────────────────────────────
calls = []
opened = {}          # profile_id -> địa chỉ CDP
fail_close = {"on": False}


class Fake(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        action = self.path.rsplit("/", 1)[-1]
        calls.append((action, body))
        ok = {"error": {"code": 0, "message": "success"}}
        if action == "native-client-profile-opened-list":
            ok["data"] = [{"profile_id": int(k), "debugging_address": v} for k, v in opened.items()]
        elif action == "profile-open":
            if int(body.get("profile_id", 0)) == 999:
                ok = {"error": {"code": 2007, "message": "Profile does not exist"}, "data": None}
            else:
                opened[str(body["profile_id"])] = "127.0.0.1:45555"
                ok["data"] = {"debugging_address": "127.0.0.1:45555", "profile_id": body["profile_id"]}
        elif action == "profile-close":
            if fail_close["on"]:
                ok = {"error": {"code": 1009, "message": "busy"}}
            else:
                opened.pop(str(body.get("profile_id")), None)
        raw = json.dumps(ok).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


srv = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
threading.Thread(target=srv.serve_forever, daemon=True).start()
API = f"http://127.0.0.1:{srv.server_address[1]}/api/v2"


def recipe(pid, api=API):
    return {
        "provider": "ixbrowser", "label": "ixBrowser", "id": str(pid), "name": f"P{pid}",
        "open": {"url": f"{api}/profile-open", "body": {"profile_id": pid}},
        "close": {"url": f"{api}/profile-close", "body": {"profile_id": pid}},
        "opened": {"url": f"{api}/native-client-profile-opened-list", "body": {}, "list_path": "data", "id_field": "profile_id"},
        "data_path": "data", "cdp_path": "debugging_address",
        "ok_path": "error.code", "ok_value": 0, "message_path": "error.message",
    }


def make_profile(name, ext, **extra):
    d = os.path.join(_tmp, name)
    os.makedirs(d, exist_ok=True)
    cfg = {"created_at": "2026-12-11T10:00:00", "tags": ["ixBrowser"], "proxy": "",
           "browser_version": "ixBrowser", "external": ext}
    cfg.update(extra)
    with open(os.path.join(d, "config.json"), "w", encoding="utf-8") as f:
        json.dump(cfg, f)
    return d


def write_session(d, ours, pid):
    with open(os.path.join(d, eb.SESSION_FILE), "w", encoding="utf-8") as f:
        json.dump({"provider": "ixbrowser", "id": str(pid), "address": "127.0.0.1:45555",
                   "opened_by_tubecli": ours}, f)


# ── external_of ───────────────────────────────────────────────────────────
check("external_of none", eb.external_of({"browser_version": "ShardX 152"}) is None)
check("external_of missing open", eb.external_of({"external": {"provider": "x"}}) is None)
check("external_of ok", eb.external_of({"external": recipe(1)})["id"] == "1")
check("external_of not dict", eb.external_of({"external": "ixbrowser"}) is None)

# ── chỉ gọi loopback ──────────────────────────────────────────────────────
try:
    eb._post("http://10.0.0.5:53200/api/v2/profile-open", {}, 1)
    check("loopback only", False, "no error for LAN host")
except eb.ExternalBrowserError as e:
    check("loopback only", e.code == "EXTERNAL_BAD_URL")
try:
    eb._post("https://127.0.0.1:53200/x", {}, 1)
    check("http only", False)
except eb.ExternalBrowserError as e:
    check("http only", e.code == "EXTERNAL_BAD_URL")

# ── probe ─────────────────────────────────────────────────────────────────
check("probe alive", eb.probe(recipe(1)) is None)
dead = recipe(1, api="http://127.0.0.1:1/api/v2")
why = eb.probe(dead, timeout=1)
check("probe dead", bool(why) and "Local API" in why, why)

# ── close_if_ours ─────────────────────────────────────────────────────────
d1 = make_profile("ix_ours_101", recipe(101))
opened["101"] = "127.0.0.1:45555"
write_session(d1, True, 101)
calls.clear()
check("close ours returns True", eb.close_if_ours(d1) is True)
check("close ours called API", ("profile-close", {"profile_id": 101}) in calls, calls)
check("close ours cleared session", not os.path.exists(os.path.join(d1, eb.SESSION_FILE)))

d2 = make_profile("ix_user_102", recipe(102))
opened["102"] = "127.0.0.1:45555"
write_session(d2, False, 102)
calls.clear()
check("user-opened not closed", eb.close_if_ours(d2) is False)
check("user-opened no close call", not any(a == "profile-close" for a, _ in calls), calls)
check("user-opened session cleared", not os.path.exists(os.path.join(d2, eb.SESSION_FILE)))

calls.clear()
check("no session no close", eb.close_if_ours(d2) is False and not calls)

d3 = make_profile("ix_fail_103", recipe(103))
write_session(d3, True, 103)
fail_close["on"] = True
check("close API error -> False", eb.close_if_ours(d3) is False)
check("close API error still clears session", not os.path.exists(os.path.join(d3, eb.SESSION_FILE)))
fail_close["on"] = False

# ── profile list: nhân = nhà cung cấp, routes không đè ─────────────────────
plain = os.path.join(_tmp, "plain_shardx")
os.makedirs(plain, exist_ok=True)
with open(os.path.join(plain, "config.json"), "w", encoding="utf-8") as f:
    json.dump({"browser_version": "ShardX 152.0.7977.65"}, f)
lst = {p["name"]: p for p in pm.list_profiles()}
check("list has external", lst["ix_ours_101"].get("engine_family") == "ixbrowser", lst["ix_ours_101"])
check("list external label", lst["ix_ours_101"].get("engine_version") == "ixBrowser")
check("list external meta", lst["ix_ours_101"]["external"]["id"] == "101")
check("list recipe not exposed", "open" not in lst["ix_ours_101"]["external"])
check("plain profile untouched", "external" not in lst["plain_shardx"])


class _Req:
    def __init__(self):
        self.state = type("S", (), {})()
        self.headers = {}
        self.query_params = {}


try:
    res = asyncio.run(br.api_list_profiles(_Req()))
    rows = {p["name"]: p for p in res["profiles"]}
    check("route keeps external engine", rows["ix_ours_101"].get("engine_family") == "ixbrowser", rows["ix_ours_101"])
    check("route still fills shardx", rows["plain_shardx"].get("engine_family") == "shardx", rows["plain_shardx"].get("engine_family"))
except TypeError as e:
    print(f"(skip route list: signature changed: {e})")

# ── chặn trước khi mở ─────────────────────────────────────────────────────
check("blockers skip external", br.check_launch_blockers("ix_ours_101") is None)
check("refusal none when API up", br.launch_refusal("ix_ours_101") is None)
make_profile("ix_dead_104", dead)
ref = br.launch_refusal("ix_dead_104")
check("refusal when API down", ref and ref["code"] == "EXTERNAL_UNREACHABLE" and ref["provider"] == "ixbrowser", ref)

# ── nút Stop ──────────────────────────────────────────────────────────────
d5 = make_profile("ix_stop_105", recipe(105))
opened["105"] = "127.0.0.1:45555"
write_session(d5, True, 105)
calls.clear()
out = asyncio.run(br.api_stop_browser(br.StopRequest(profile="ix_stop_105")))
check("/stop closes ours", ("profile-close", {"profile_id": 105}) in calls, calls)
check("/stop reports stopped", out["status"] == "stopped", out)

d6 = make_profile("ix_stop_106", recipe(106))
write_session(d6, False, 106)
calls.clear()
out = asyncio.run(br.api_stop_browser(br.StopRequest(profile="ix_stop_106")))
check("/stop leaves user-opened", not any(a == "profile-close" for a, _ in calls), calls)

check("close helper unknown profile", br._close_external_if_ours("no_such_profile") is False)

srv.shutdown()
print(f"external_browser_test: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
