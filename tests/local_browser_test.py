# -*- coding: utf-8 -*-
"""Trình duyệt GỐC của máy làm nhân hồ sơ — phía Python (local_browsers.py + móc trong external_browser.py, routes.py,
profile_manager.py) — 18/12/2026.

User: «làm mới không cần chép profile đang chạy, mở mới chọn trình duyệt gốc».

  A. dò trình duyệt: chỉ chỗ cài chuẩn trong local_browsers.json, theo nền tảng; phiên bản đọc từ thư mục số
  B. external_of / probe / engine_info nhận kind «local»; ixBrowser giữ nguyên
  C. proxy_problem: có mật khẩu / kiểu lạ / thiếu cổng → câu từ chối
  D. tạo hồ sơ: POST /profiles local_browser → config.external kind local, không xin vân tay; chưa cài → 400;
     proxy có mật khẩu → 400 (không tạo thư mục); /engine/versions có local_browsers
  E. launch_refusal: chưa cài → từ chối; proxy có mật khẩu (kể cả từ Kho) → LOCAL_PROXY_UNSUPPORTED
  F. đóng: close_if_ours giết ĐÚNG tiến trình chạy trên thư mục dữ liệu của hồ sơ; pid khác → không giết

Chạy: python tests/local_browser_test.py — không mở trình duyệt thật, hồ sơ trong thư mục tạm.
"""
import json
import os
import subprocess
import sys
import tempfile
import time

_tmp = tempfile.mkdtemp(prefix="localbrowser_")
os.environ["TUBECLI_BROWSER_PROFILES_DIR"] = _tmp
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

from tubecli.extensions.browser import external_browser as eb  # noqa: E402
from tubecli.extensions.browser import local_browsers as LB  # noqa: E402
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


check("0 hồ sơ nằm trong thư mục tạm", os.path.realpath(pm.PROFILES_DIR).startswith(os.path.realpath(_tmp)), pm.PROFILES_DIR)

# ════ A. dò ════
FAKE_ROOT = os.path.join(_tmp, "_install")
CHROME_EXE = os.path.join(FAKE_ROOT, "Google", "Chrome", "Application", "chrome.exe")
os.makedirs(os.path.join(os.path.dirname(CHROME_EXE), "158.0.1.2"))
os.makedirs(os.path.join(os.path.dirname(CHROME_EXE), "159.0.8154.108"))
open(CHROME_EXE, "w").close()
os.environ["ProgramFiles"] = FAKE_ROOT
os.environ.pop("ProgramFiles(x86)", None)
os.environ["LOCALAPPDATA"] = os.path.join(_tmp, "_nolocal")
LB.PLATFORM = "win32"
_real_exists = LB.EXISTS
LB.EXISTS = lambda p: os.path.realpath(p).startswith(os.path.realpath(FAKE_ROOT)) and os.path.isfile(p)

found = LB.detect()
check("A1 dò ra Chrome ở chỗ cài chuẩn, phiên bản = thư mục số lớn nhất",
      found == [{"id": "chrome", "label": "Google Chrome", "version": "159.0.8154.108"}], found)
check("A2 API không lộ đường dẫn file chạy", all("exe" not in b for b in found), found)
check("A3 resolve trả exe nội bộ", (LB.resolve("chrome") or {}).get("exe") == os.path.expandvars(
    "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"), LB.resolve("chrome"))
check("A4 id lạ / firefox → None", LB.resolve("firefox") is None and LB.resolve("../../x") is None)
LB.PLATFORM = "linux"
check("A5 nền tảng khác dùng danh sách khác", LB.resolve("chrome") is None)
LB.PLATFORM = "win32"

# ════ B. móc external ════
ext = LB.external_block("chrome", "p1")
check("B1 khối external kind local", ext == {"provider": "chrome", "kind": "local", "browser": "chrome",
                                             "label": "Google Chrome", "id": "p1", "name": ""}, ext)
check("B2 external_of nhận kind local", eb.external_of({"external": ext}) is ext)
check("B3 ixBrowser thiếu công thức vẫn bị bỏ", eb.external_of({"external": {"provider": "ixbrowser"}}) is None)
check("B4 probe: đã cài → None", eb.probe(ext) is None)
check("B5 probe: chưa cài → câu báo", "not installed" in (eb.probe(dict(ext, browser="brave", label="Brave")) or ""))
info = eb.engine_info({"external": ext})
check("B6 engine_info: nhãn + phiên bản, kind", info["engine_version"] == "Google Chrome 159.0.8154.108"
      and info["external"]["kind"] == "local" and info["engine_installed"] is True, info)
try:
    LB.external_block("brave", "x")
    check("B7 external_block chưa cài → ValueError", False)
except ValueError:
    check("B7 external_block chưa cài → ValueError", True)

# ════ C. proxy ════
check("C1 không proxy → None", LB.proxy_problem("") is None)
check("C2 socks5 không mật khẩu → None", LB.proxy_problem("socks5://1.2.3.4:1080") is None)
check("C3 host:port → None", LB.proxy_problem("1.2.3.4:3128") is None)
check("C4 có mật khẩu → từ chối", "password" in (LB.proxy_problem("socks5://u:p@1.2.3.4:1080") or ""))
check("C5 kiểu lạ → từ chối", "not supported" in (LB.proxy_problem("ftp://1.2.3.4:21") or ""))
check("C6 thiếu cổng → từ chối", "port" in (LB.proxy_problem("http://1.2.3.4") or ""))

# ════ D. tạo hồ sơ qua route ════
from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

app = FastAPI()
app.include_router(br.router)
client = TestClient(app)
_fp_calls = []
pm.get_fingerprint = lambda name, *a, **k: _fp_calls.append(name)       # không gọi API vân tay thật

r = client.post("/api/v1/browser/profiles", json={"name": "chrome1", "local_browser": "chrome",
                                                  "proxy": "socks5://1.2.3.4:1080"})
cfg = pm.get_profile("chrome1") or {}
check("D1 tạo hồ sơ Chrome gốc", r.status_code == 200 and (cfg.get("external") or {}).get("kind") == "local"
      and cfg["external"]["browser"] == "chrome" and cfg.get("browser_version") == "local:chrome", (r.text, cfg))
check("D2 không xin vân tay ShardX/BAS", "chrome1" not in _fp_calls, _fp_calls)
check("D3 giữ proxy không mật khẩu", cfg.get("proxy") == "socks5://1.2.3.4:1080", cfg.get("proxy"))
r = client.post("/api/v1/browser/profiles", json={"name": "brave1", "local_browser": "brave"})
check("D4 chưa cài → 400, không tạo thư mục", r.status_code == 400 and not os.path.isdir(os.path.join(pm.PROFILES_DIR, "brave1")),
      r.text)
r = client.post("/api/v1/browser/profiles", json={"name": "chrome2", "local_browser": "chrome",
                                                  "proxy": "socks5://u:p@1.2.3.4:1080"})
check("D5 proxy có mật khẩu → 400, không tạo thư mục", r.status_code == 400 and "password" in r.text
      and not os.path.isdir(os.path.join(pm.PROFILES_DIR, "chrome2")), r.text)
r = client.put("/api/v1/browser/profiles/chrome1", json={"proxy": "http://u:p@9.9.9.9:80"})
check("D6 sửa hồ sơ gốc sang proxy có mật khẩu → 400", r.status_code == 400 and "password" in r.text, r.text)
check("D7 … proxy cũ giữ nguyên", (pm.get_profile("chrome1") or {}).get("proxy") == "socks5://1.2.3.4:1080")
r = client.put("/api/v1/browser/profiles/chrome1", json={"browser_version": "ShardX 157.0.8103.39", "proxy": "1.2.3.4:3128"})
cfg = pm.get_profile("chrome1") or {}
check("D7b hồ sơ gốc: lưu kèm browser_version khác → giữ local:chrome, proxy mới vẫn lưu",
      r.status_code == 200 and cfg.get("browser_version") == "local:chrome" and cfg.get("proxy") == "http://1.2.3.4:3128", (r.text, cfg))
client.put("/api/v1/browser/profiles/chrome1", json={"proxy": "socks5://1.2.3.4:1080"})
r = client.post("/api/v1/browser/profiles", json={"name": "shardx1"})
check("D8 hồ sơ thường vẫn đi đường cũ (xin vân tay, không external)", r.status_code == 200 and "shardx1" in _fp_calls
      and not (pm.get_profile("shardx1") or {}).get("external"), r.text)
r = client.put("/api/v1/browser/profiles/shardx1", json={"browser_version": "local:chrome"})
check("D8b hồ sơ thường không đổi thành local: được (400)", r.status_code == 400
      and not str((pm.get_profile("shardx1") or {}).get("browser_version") or "").startswith("local:"), r.text)
check("D9 _local_browsers_safe cho /engine/versions", br._local_browsers_safe() == found)
_real_detect = LB.detect
LB.detect = lambda: (_ for _ in ()).throw(RuntimeError("boom"))
check("D10 dò hỏng → [] (không làm hỏng danh sách nhân)", br._local_browsers_safe() == [])
LB.detect = _real_detect

# ════ D11. /stop: trình duyệt gốc đóng êm TRƯỚC khi giết cây preview (taskkill /T /F cuốn luôn Chrome) ════
_order = []
_real_close, _real_spfp = br._close_external_if_ours, br.stop_preview_for_profile
br._close_external_if_ours = lambda prof: (_order.append(("close", prof)), True)[1]
br.stop_preview_for_profile = lambda prof: (_order.append(("kill_preview", prof)), False)[1]
r = client.post("/api/v1/browser/stop", json={"profile": "chrome1"})
check("D11 hồ sơ gốc: đóng êm trước khi giết preview", r.status_code == 200
      and _order[:2] == [("close", "chrome1"), ("kill_preview", "chrome1")], (r.text, _order))
_order.clear()
client.post("/api/v1/browser/stop", json={"profile": "shardx1"})
check("D12 hồ sơ ShardX: thứ tự cũ (giết preview trước, không đóng sớm)",
      _order and _order[0] == ("kill_preview", "shardx1"), _order)
br._close_external_if_ours, br.stop_preview_for_profile = _real_close, _real_spfp

# ════ G. tạo hồ sơ MỚI trong ixBrowser từ «+ Profile» (giả lập Local API + extension) ════
from tubecli.core import account_login as AL  # noqa: E402
from fastapi import APIRouter  # noqa: E402

r = client.get("/api/v1/browser/engine/versions")
check("G0 chưa cài extension ixBrowser → ixbrowser.installed false", r.status_code == 200
      and (r.json().get("ixbrowser") or {}).get("installed") is False, r.text[:200])
r = client.post("/api/v1/browser/profiles", json={"name": "ix1", "ixbrowser": True})
check("G1 chưa cài extension → 400 nói rõ", r.status_code == 400 and "not installed" in r.text, r.text)

_ix_calls = []
_ix_groups = [{"id": 7, "title": "Old"}]


def _fake_ix(action, body):
    _ix_calls.append((action, body))
    if action == "group-list":
        return {"data": list(_ix_groups)}
    if action == "group-create":
        _ix_groups.append({"id": 9, "title": body["title"]})
        return None
    if action == "profile-create":
        return 555
    raise AssertionError(action)


ixr = APIRouter()


@ixr.get("/api/v1/ixbrowser/status")
def _ix_status():
    return {"reachable": True}


@ixr.post("/api/v1/ixbrowser/sync")
def _ix_sync():                                     # extension thật: tạo hồ sơ giữ chỗ ix_<tên>_<id>
    d = os.path.join(pm.PROFILES_DIR, "ix_shop-01_555")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "config.json"), "w", encoding="utf-8") as f:
        json.dump({"external": {"provider": "ixbrowser", "id": 555, "name": "shop-01"}, "browser_version": "ixbrowser"}, f)
    return {"created": ["ix_shop-01_555"]}


app.include_router(ixr)
AL.IX_CALL = _fake_ix
AL.PROXY_IS_SOCKS5 = lambda h, p: True
r = client.get("/api/v1/browser/engine/versions")
check("G2 cài extension → ixbrowser.installed true", (r.json().get("ixbrowser") or {}).get("installed") is True, r.text[:200])
r = client.post("/api/v1/browser/profiles", json={"name": "shop-01", "ixbrowser": True, "ix_group": "Shops",
                                                  "proxy": "user:pw@5.6.7.8:1080"})
body = r.json() if r.status_code == 200 else {}
check("G3 tạo trong ixBrowser rồi trả tên hồ sơ giữ chỗ đã đồng bộ", r.status_code == 200
      and body.get("profile", {}).get("name") == "ix_shop-01_555"
      and (body["profile"].get("external") or {}).get("provider") == "ixbrowser", r.text)
pc = next((b for a_, b in _ix_calls if a_ == "profile-create"), {})
check("G4 nhóm chưa có → tạo nhóm, hồ sơ vào đúng nhóm", ("group-create", {"title": "Shops", "sort": 0}) in _ix_calls
      and pc.get("group_id") == 9, _ix_calls)
check("G5 proxy CÓ mật khẩu vẫn dùng được (ixBrowser tự đăng nhập), đúng kiểu socks5",
      (pc.get("proxy_config") or {}).get("proxy_type") == "socks5" and pc["proxy_config"].get("proxy_user") == "user"
      and pc["proxy_config"].get("proxy_ip") == "5.6.7.8" and pc.get("name") == "shop-01", pc)
_ix_calls.clear()
r = client.post("/api/v1/browser/profiles", json={"name": "shop-02", "ixbrowser": True})
pc = next((b for a_, b in _ix_calls if a_ == "profile-create"), {})
check("G6 không nhóm → nhóm «TubeCLI»; không proxy → chế độ tuỳ chỉnh «direct» (mode 3 là proxy đã mua, đòi proxy_id)",
      ("group-create", {"title": "TubeCLI", "sort": 0}) in _ix_calls
      and pc.get("proxy_config") == {"proxy_mode": 2, "proxy_type": "direct"},
      _ix_calls)
AL.IX_CALL = lambda a_, b_: (_ for _ in ()).throw(AL.LoginRefused("ixBrowser does not answer at x — open the ixBrowser app"))
r = client.post("/api/v1/browser/profiles", json={"name": "shop-03", "ixbrowser": True})
check("G7 app ixBrowser tắt → 400 nói mở app", r.status_code == 400 and "open the ixBrowser app" in r.text, r.text)
# Lõi CŨ nhận routes.py này qua hot-patch: account_login chưa có create_ix_profile → không mời, bấm thì 400 chứ không 500
_saved_create = AL.create_ix_profile
del AL.create_ix_profile
r = client.get("/api/v1/browser/engine/versions")
check("G8 lõi cũ (thiếu create_ix_profile) → ixbrowser.installed false", (r.json().get("ixbrowser") or {}).get("installed") is False, r.text[:200])
r = client.post("/api/v1/browser/profiles", json={"name": "shop-04", "ixbrowser": True})
check("G9 lõi cũ → 400 «Update TubeCLI», không 500", r.status_code == 400 and "Update TubeCLI" in r.text, r.text)
AL.create_ix_profile = _saved_create

# ════ E. launch_refusal ════
check("E1 hồ sơ gốc đã cài, proxy ổn → mở được", br.launch_refusal("chrome1") is None, br.launch_refusal("chrome1"))
p = pm.get_profile("chrome1")
cfg_path = os.path.join(pm.PROFILES_DIR, "chrome1", "config.json")
with open(cfg_path, encoding="utf-8") as f:
    raw = json.load(f)
raw["proxy"] = "socks5://u:p@1.2.3.4:1080"            # vd. Kho vừa đổi sang proxy có mật khẩu
with open(cfg_path, "w", encoding="utf-8") as f:
    json.dump(raw, f)
ref = br.launch_refusal("chrome1")
check("E2 proxy có mật khẩu → LOCAL_PROXY_UNSUPPORTED (không mở bằng IP thật)",
      (ref or {}).get("code") == "LOCAL_PROXY_UNSUPPORTED", ref)
raw["proxy"] = ""
raw["external"] = dict(raw["external"], browser="brave", provider="brave", label="Brave")
with open(cfg_path, "w", encoding="utf-8") as f:
    json.dump(raw, f)
ref = br.launch_refusal("chrome1")
check("E3 trình duyệt đã gỡ → từ chối kèm lý do", (ref or {}).get("code") == "EXTERNAL_UNREACHABLE"
      and "not installed" in (ref or {}).get("message", ""), ref)

# ════ F0. cdp_close: không có DevToolsActivePort / file rác → False, không treo ════
_d = tempfile.mkdtemp(dir=_tmp)
check("F0a chưa có DevToolsActivePort → False", LB.cdp_close(_d) is False)
with open(os.path.join(_d, "DevToolsActivePort"), "w") as f:
    f.write("abc\n/x\n")
check("F0b file rác → False", LB.cdp_close(_d) is False)
with open(os.path.join(_d, "DevToolsActivePort"), "w") as f:
    f.write("1\n/devtools/browser/zzz\n")                 # cổng 1: không ai nghe
_t0 = time.time()
check("F0c cổng chết → False nhanh", LB.cdp_close(_d, timeout=2) is False and time.time() - _t0 < 5)

# ════ F. đóng đúng tiến trình ════
LB.EXISTS = _real_exists
prof_dir = os.path.join(_tmp, "killme")
data_dir = os.path.join(prof_dir, LB.DATA_DIR_NAME)
os.makedirs(data_dir)
with open(os.path.join(prof_dir, "config.json"), "w", encoding="utf-8") as f:
    json.dump({"external": ext}, f)
proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", f"--user-data-dir={data_dir}"])
other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", "--user-data-dir=" + os.path.join(_tmp, "x")])
try:
    with open(os.path.join(prof_dir, eb.SESSION_FILE), "w", encoding="utf-8") as f:
        json.dump({"kind": "local", "opened_by_tubecli": True, "pid_browser": other.pid}, f)
    check("F1 pid trong phiên KHÔNG chạy trên thư mục hồ sơ → không giết", eb.close_if_ours(prof_dir) is False
          and other.poll() is None)
    with open(os.path.join(prof_dir, eb.SESSION_FILE), "w", encoding="utf-8") as f:
        json.dump({"kind": "local", "opened_by_tubecli": True, "pid_browser": proc.pid}, f)
    _calls = []
    LB.CDP_CLOSE = lambda d: (_calls.append(d), False)[1]   # tiến trình giả không có CDP → rơi xuống đường cưỡng bức
    check("F2 đúng tiến trình của hồ sơ → giết", eb.close_if_ours(prof_dir) is True)
    check("F2b thử đóng ÊM bằng CDP Browser.close trên đúng thư mục dữ liệu trước, rồi mới cưỡng bức",
          _calls == [data_dir], _calls)
    time.sleep(0.5)
    check("F3 … đã thoát, phiên dọn", proc.poll() is not None and eb.read_session(prof_dir) is None, proc.poll())
    with open(os.path.join(prof_dir, eb.SESSION_FILE), "w", encoding="utf-8") as f:
        json.dump({"kind": "local", "opened_by_tubecli": False, "pid_browser": other.pid}, f)
    check("F4 phiên không do TubeCLI mở → không giết", eb.close_if_ours(prof_dir) is False and other.poll() is None)
finally:
    for p_ in (proc, other):
        if p_.poll() is None:
            p_.kill()

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
