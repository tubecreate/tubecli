"""Đăng nhập tài khoản Google của Keychain vào hồ sơ trình duyệt qua MCP — browser_login / browser_login_status.

Chạy:  python tests/account_login_test.py      (mã thoát 0 = đạt)

Vì sao (user 13/12/2026): «ghi lại công cụ login ixbrowser vào mcp». core/account_login.py: chọn tài khoản trong két,
tạo / dùng lại hồ sơ (TubeCLI hoặc ixBrowser có proxy của tài khoản), gán tài khoản, chạy node account_login.mjs đăng nhập,
ghi kênh YouTube vào bảng kênh của két.

Cách ly: két + hồ sơ ở thư mục tạm; API ixBrowser, gọi route trong tiến trình, node, thăm dò SOCKS5 và lấy vân tay đều giả
— không mạng, không mở trình duyệt, không đụng data thật.
"""
import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

TMP = os.path.realpath(tempfile.mkdtemp(prefix="acc_login_"))
PROFILES = os.path.join(TMP, "profiles")
os.makedirs(PROFILES)
os.environ["TUBECLI_BROWSER_PROFILES_DIR"] = PROFILES      # TRƯỚC khi nạp profile_manager

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"[PASS] {name}")
    else:
        failed += 1
        print(f"[FAIL] {name}  {str(detail)[:400]}")


from tubecli.core import account_login as AL, claude_connector as CC  # noqa: E402
from tubecli.extensions.browser import profile_manager as PM  # noqa: E402
from tubecli.extensions.keychain import channels as CH, crypto, routes as KR, store as KS  # noqa: E402

check("0 hồ sơ ở thư mục tạm", os.path.realpath(PM.PROFILES_DIR) == PROFILES, PM.PROFILES_DIR)
PM.get_fingerprint = lambda name, *a, **k: None            # không gọi mạng lấy vân tay
crypto.init(os.path.join(TMP, "key"))
STORE = KS.KeychainStore(os.path.join(TMP, "keychain.json"))
KR.set_store(STORE)
AL._ix_api_url = lambda: "http://ix.invalid"

PW1, PW2, TOTP = "Pa55 word one", "Second#pw", "JBSWY3DPEHPK3PXP"
PROXY_PW = "proxyS3cret"
g1 = STORE.create({"platform": "google", "username": "alpha@gmail.com", "secret": PW1, "totp": TOTP,
                   "group": "ixb", "proxy": f"10.0.0.1:1080:puser:{PROXY_PW}"})
g2 = STORE.create({"platform": "google", "username": "beta@gmail.com", "secret": PW2, "group": "ixb"})
g3 = STORE.create({"platform": "google", "username": "nopw@gmail.com", "group": "other"})
tk = STORE.create({"platform": "tiktok", "username": "tiki", "secret": "x"})
SECRETS = [PW1, PW2, TOTP, PROXY_PW]


def no_secret(s):
    return not any(x in s for x in SECRETS)


def text(res):
    return "".join(c.get("text", "") for c in (res.get("result") or res).get("content", []))


# ── node giả ──────────────────────────────────────────────────────────────
NODE_CALLS = []
NODE_PLAN = {}          # email → kết quả


def fake_node(payload):
    NODE_CALLS.append(dict(payload))
    r = NODE_PLAN.get(payload["email"]) or {"ok": True, "signedIn": True, "stage": "done",
                                            "youtube": {"checked": True, "channels": []}}
    return dict(r), ["[AccountLogin] fake"]


AL.RUN_NODE = fake_node


async def finish_all():
    for _ in range(200):
        tasks = list(AL._TASKS.values())
        if not tasks:
            return
        await asyncio.gather(*tasks, return_exceptions=True)


# ── A. chọn tài khoản ─────────────────────────────────────────────────────
rows = AL.resolve_accounts(STORE, ["ALPHA@gmail.com"], "")
check("A1 theo email (không phân biệt hoa thường)", [r["id"] for r in rows] == [g1["id"]], rows)
rows = AL.resolve_accounts(STORE, [g2["id"]], "ixb")
check("A2 nhóm + id, không trùng", sorted(r["id"] for r in rows) == sorted([g1["id"], g2["id"]]), rows)
check("A3 bản trả về không có bí mật", no_secret(json.dumps(rows)))
for args, want, name in (((["nobody@gmail.com"], ""), "No Google account", "A4 email lạ"),
                         ((["tiki"], ""), "tiktok account", "A5 tài khoản TikTok"),
                         (([], "other"), "No password saved", "A6 thiếu mật khẩu"),
                         (([], ""), "Name the accounts", "A7 không nói gì"),
                         (([], "zzz"), "has no Google account", "A8 nhóm rỗng")):
    try:
        AL.resolve_accounts(STORE, *args)
        check(name, False, "không từ chối")
    except AL.LoginRefused as e:
        check(name, want in str(e), str(e))

# ── B. proxy cho ixBrowser ─────────────────────────────────────────────────
probes = []
AL.PROXY_IS_SOCKS5 = lambda h, p: probes.append((h, p)) or True
c = AL._ix_proxy_config("10.0.0.1:1080:puser:pw")
check("B1 không ghi giao thức + trả lời SOCKS5 ⇒ socks5 có mật khẩu",
      c == {"proxy_mode": 2, "proxy_type": "socks5", "proxy_ip": "10.0.0.1", "proxy_port": "1080",
            "proxy_user": "puser", "proxy_password": "pw"} and probes == [("10.0.0.1", 1080)], c)
AL.PROXY_IS_SOCKS5 = lambda h, p: False
c = AL._ix_proxy_config("10.0.0.2:8080")
check("B2 không trả lời SOCKS5 ⇒ http", c["proxy_type"] == "http" and c["proxy_port"] == "8080", c)
probes.clear()
AL.PROXY_IS_SOCKS5 = lambda h, p: probes.append(1) or True
c = AL._ix_proxy_config("http://u:p@10.0.0.3:3128")
check("B3 có ghi giao thức ⇒ theo đó, không thăm dò", c["proxy_type"] == "http" and not probes, c)
check("B4 không proxy ⇒ kết nối thẳng", AL._ix_proxy_config("") == {"proxy_mode": 2, "proxy_type": "direct"})
try:
    AL._ix_proxy_config("not a proxy")
    check("B5 proxy hỏng ⇒ từ chối", False)
except AL.LoginRefused as e:
    check("B5 proxy hỏng ⇒ từ chối", "not a valid" in str(e), str(e))
AL.PROXY_IS_SOCKS5 = lambda h, p: True

# ── C. quyền MCP ───────────────────────────────────────────────────────────
r = asyncio.run(CC.call("browser_login", {"accounts": ["alpha@gmail.com"]}, "write", False, app=None, perms=("share",),
                        grant=7))
check("C1 không có quyền «keychain» ⇒ từ chối", r["result"]["isError"] and "Keychain" in text(r), text(r))
check("C2 … và không chạy gì", not NODE_CALLS and not AL._JOBS)
tw = {t["name"] for t in CC.list_tools("write")}
tr = {t["name"] for t in CC.list_tools("read")}
check("C3 mức ghi thấy browser_login + browser_login_status", {"browser_login", "browser_login_status"} <= tw)
check("C4 mức đọc chỉ thấy browser_login_status", "browser_login_status" in tr and "browser_login" not in tr, tr)

# ── D. hồ sơ TubeCLI qua công cụ MCP ───────────────────────────────────────
NODE_PLAN["beta@gmail.com"] = {"ok": True, "signedIn": True, "alreadySignedIn": False, "stage": "done",
                               "youtube": {"checked": True, "channels": [{"name": "Beta Show", "handle": "@betashow",
                                                                          "id": "UC" + "b" * 22}]}}


async def scen_d():
    r = await CC.call("browser_login", {"accounts": ["beta@gmail.com"], "provider": "tubecli"}, "write", False,
                      app=None, perms=("keychain",), grant=7)
    await finish_all()
    s = await CC.call("browser_login_status", {}, "write", False, app=None, perms=("keychain",), grant=7)
    return r, s


r, s = asyncio.run(scen_d())
check("D1 bắt đầu được", not r["result"]["isError"] and "browser_login_status" in text(r), text(r))
st = json.loads(text(s).split("\nFailed")[0])
acc = st["accounts"][0]
check("D2 xong, đăng nhập được", st["status"] == "finished" and st["signed_in"] == 1 and acc["status"] == "signed_in", st)
check("D3 tạo hồ sơ TubeCLI mới", acc.get("profile_created") and os.path.isdir(os.path.join(PROFILES, acc["profile"])), acc)
cfg = PM.get_profile(acc["profile"]) or {}
check("D4 hồ sơ mang tài khoản (để tự đăng nhập lần sau)", (cfg.get("google_account") or {}).get("password") == PW2,
      list(cfg))
check("D5 két ghi hồ sơ cho tài khoản", acc["profile"] in (STORE.get(g2["id"]) or {}).get("profiles", []))
p = NODE_CALLS[-1]
check("D6 node nhận đủ: email, mật khẩu, thư mục hồ sơ; không làm nóng hồ sơ TubeCLI",
      p["email"] == "beta@gmail.com" and p["password"] == PW2 and p["profilesDir"] == PM.PROFILES_DIR
      and p["profile"] == acc["profile"] and p["warmup"] is False and p["youtube"] is True, {k: p[k] for k in ("profile", "warmup")})
check("D7 kênh YouTube trả về", acc.get("youtube", {}).get("channels", [{}])[0].get("handle") == "@betashow", acc)
v = CH.view(STORE, "betashow")
check("D8 kênh vào bảng kênh của két (nguồn browser)", v.get("rows") and "Beta Show" in json.dumps(v), v)
check("D9 trạng thái + kết quả không lộ bí mật", no_secret(text(r)) and no_secret(text(s)))

# ── E. hồ sơ ixBrowser ─────────────────────────────────────────────────────
IX = {"profiles": [], "groups": [], "calls": []}


def fake_ix(action, body):
    IX["calls"].append((action, json.loads(json.dumps(body))))
    if action == "profile-list":
        return {"data": IX["profiles"], "total": len(IX["profiles"])}
    if action == "group-list":
        return {"data": IX["groups"]}
    if action == "group-create":
        IX["groups"].append({"id": 5, "title": body["title"]})
        return None
    if action == "profile-create":
        IX["profiles"].append({"profile_id": 77, "name": body["name"], "group_id": body.get("group_id")})
        return 77
    raise AssertionError(action)


AL.IX_CALL = fake_ix
ROUTES = []


async def fake_call(method, path, query=None):
    ROUTES.append((method, path))
    if path == "/api/v1/ixbrowser/status":
        return 200, {"ok": True}
    if path == "/api/v1/ixbrowser/sync":
        for it in IX["profiles"]:
            d = os.path.join(PROFILES, f"ix_{it['name'].split('@')[0]}_{it['profile_id']}")
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, "config.json"), "w", encoding="utf-8") as f:
                json.dump({"name": os.path.basename(d), "external": {"provider": "ixbrowser",
                                                                     "id": str(it["profile_id"])}}, f)
        return 200, {"created": len(IX["profiles"])}
    return 404, {"detail": "not found"}


NODE_PLAN["alpha@gmail.com"] = {"ok": True, "signedIn": True, "stage": "done",
                                "youtube": {"checked": True, "channels": []}}


async def scen_e():
    job = AL.start(STORE, ["alpha@gmail.com"], "", "ixbrowser", True, fake_call)
    await finish_all()
    return job


job = asyncio.run(scen_e())
acc = AL.summary(job)["accounts"][0]
create = next((b for a, b in IX["calls"] if a == "profile-create"), None)
check("E1 tạo hồ sơ ixBrowser tên = email, trang Google", create and create["name"] == "alpha@gmail.com"
      and create["site_url"].startswith("https://accounts.google.com"), create)
check("E2 nhóm ixBrowser theo nhóm két (tạo khi chưa có)", ("group-create", {"title": "ixb", "sort": 0}) in IX["calls"]
      and create.get("group_id") == 5, IX["calls"])
check("E3 proxy của tài khoản đi vào ixBrowser (socks5 + mật khẩu)", create["proxy_config"]["proxy_type"] == "socks5"
      and create["proxy_config"]["proxy_password"] == PROXY_PW and create["proxy_config"]["proxy_user"] == "puser",
      create["proxy_config"]["proxy_type"])
check("E4 đồng bộ extension rồi dùng hồ sơ giữ chỗ", ("POST", "/api/v1/ixbrowser/sync") in ROUTES
      and acc["profile"] == "ix_alpha_77" and acc["status"] == "signed_in", acc)
check("E5 hồ sơ ixBrowser mới ⇒ làm nóng trước khi đăng nhập; 2FA đi kèm",
      NODE_CALLS[-1]["warmup"] is True and NODE_CALLS[-1]["twoFactorCodes"] == TOTP)
check("E6 tài khoản chưa có kênh ⇒ youtube.channels rỗng", acc.get("youtube") == {"channels": []}, acc)
check("E7 kết quả không lộ bí mật (kể cả mật khẩu proxy)", no_secret(json.dumps(AL.summary(job))))
IX["calls"].clear()
ROUTES.clear()
job = asyncio.run(scen_e())
acc = AL.summary(job)["accounts"][0]
check("E8 chạy lại ⇒ dùng lại hồ sơ đã gắn, không tạo, không làm nóng",
      acc["profile"] == "ix_alpha_77" and not acc.get("profile_created")
      and not any(a == "profile-create" for a, _ in IX["calls"]) and NODE_CALLS[-1]["warmup"] is False, IX["calls"])
# hồ sơ ixBrowser trùng tên có sẵn (tạo tay) nhưng chưa gắn với két ⇒ dùng lại, không tạo thêm
IX["profiles"].append({"profile_id": 91, "name": "beta@gmail.com"})
IX["calls"].clear()


async def scen_e2():
    job = AL.start(STORE, ["beta@gmail.com"], "", "ixbrowser", False, fake_call)
    await finish_all()
    return job


job = asyncio.run(scen_e2())
acc = AL.summary(job)["accounts"][0]
check("E9 hồ sơ ixBrowser trùng email có sẵn ⇒ dùng lại", acc["profile"] == "ix_beta_91"
      and not any(a == "profile-create" for a, _ in IX["calls"]), (acc, IX["calls"]))
check("E10 youtube=false ⇒ báo cho node", NODE_CALLS[-1]["youtube"] is False)


async def no_ext(method, path, query=None):
    return 404, {"detail": "Not Found"}


async def scen_e3():
    job = AL.start(STORE, [g2["id"]], "", "ixbrowser", True, no_ext)
    await finish_all()
    return job


shutil.rmtree(os.path.join(PROFILES, "ix_beta_91"))
STORE.update(g2["id"], {"profiles": []})
job = asyncio.run(scen_e3())
acc = AL.summary(job)["accounts"][0]
check("E11 chưa cài extension ixBrowser ⇒ lỗi chỉ đường Chợ", acc["status"] == "failed" and "Market" in acc["error"], acc)

# ── F. đăng nhập hỏng + lọc nhật ký ────────────────────────────────────────
NODE_PLAN["alpha@gmail.com"] = {"ok": False, "signedIn": False, "stage": "verify",
                                "error": "Google asked for more verification or refused the sign-in — finish it by hand",
                                "youtube": {"checked": False, "channels": []}}


async def scen_f():
    job = AL.start(STORE, ["alpha@gmail.com"], "", "auto", True, fake_call)
    await finish_all()
    return job


job = asyncio.run(scen_f())
sm = AL.summary(job)
acc = sm["accounts"][0]
check("F1 hỏng ⇒ failed + lỗi + giai đoạn + nhật ký", sm["failed"] == 1 and acc["status"] == "failed"
      and "more verification" in acc["error"] and acc["stage"] == "verify" and acc.get("log"), acc)
check("F2 auto ⇒ dùng hồ sơ đã gắn (ixBrowser)", acc["profile"] == "ix_alpha_77", acc)
log = AL._clean_log("\n".join([
    "[Login] Typing email", f"[Login] typed {PW1} somewhere", "[2FA] Fetching live TOTP code from: http://x/2fa",
    "proxy auth ok", "@@RESULT@@ {}", "[Login] done"]), [PW1, TOTP])
check("F3 nhật ký: bỏ dòng nhạy cảm, che mật khẩu, bỏ dòng kết quả",
      log == ["[Login] Typing email", "[Login] typed *** somewhere", "[Login] done"], log)

# ── G. một lượt mỗi lúc ────────────────────────────────────────────────────
gate = threading.Event()


def slow_node(payload):
    gate.wait(10)
    return {"ok": True, "signedIn": True, "stage": "done", "youtube": {"checked": False}}, []


AL.RUN_NODE = slow_node


async def scen_g():
    j1 = AL.start(STORE, ["beta@gmail.com"], "", "tubecli", False, fake_call)
    await asyncio.sleep(0.2)
    try:
        AL.start(STORE, ["alpha@gmail.com"], "", "tubecli", False, fake_call)
        busy = None
    except AL.LoginRefused as e:
        busy = str(e)
    gate.set()
    await finish_all()
    return j1, busy


j1, busy = asyncio.run(scen_g())
check("G1 đang chạy ⇒ lượt thứ hai bị từ chối", busy and "still going" in busy, busy)
check("G2 lượt đầu vẫn xong", j1["status"] == "finished" and j1["signed_in"] == 1, j1["status"])
try:
    AL.start(STORE, ["beta@gmail.com"], "", "chrome", False, fake_call)
    check("G3 provider lạ ⇒ từ chối", False)
except AL.LoginRefused as e:
    check("G3 provider lạ ⇒ từ chối", "provider must be" in str(e))
try:
    AL.get("lg_nope")
    check("G5 id lạ", False)
except AL.LoginRefused as e:
    check("G5 id lạ ⇒ liệt kê id đã biết", "Known:" in str(e))

# ── H. worker node ─────────────────────────────────────────────────────────
mjs = (ROOT / "tubecli" / "extensions" / "browser" / "account_login.mjs").read_text(encoding="utf-8")
check("H1 bí mật chỉ qua stdin (không đọc argv)", "process.argv" not in mjs and "process.stdin" in mjs)
check("H2 có làm nóng + đóng hồ sơ ở finally", "inp.warmup" in mjs and "context.close()" in mjs)
login_js = (ROOT / "tubecli" / "extensions" / "browser" / "actions" / "login.js").read_text(encoding="utf-8")
check("H3 login.js không in địa chỉ có khoá 2FA", "apiUrl.split('?')[0]" in login_js
      and "Fetching live TOTP code from: ${apiUrl}`" not in login_js)
node = shutil.which("node")
if node:
    r = subprocess.run([node, "--check", str(ROOT / "tubecli" / "extensions" / "browser" / "account_login.mjs")],
                       capture_output=True, text=True)
    check("H4 account_login.mjs đúng cú pháp", r.returncode == 0, r.stderr)
    r = subprocess.run([node, str(ROOT / "tubecli" / "extensions" / "browser" / "account_login.mjs")],
                       input="{}", capture_output=True, text=True, timeout=60)
    res = [ln for ln in r.stdout.splitlines() if ln.startswith("@@RESULT@@")]
    check("H5 thiếu hồ sơ/email ⇒ một dòng kết quả, không mở trình duyệt",
          len(res) == 1 and "profile and email are required" in res[0], r.stdout[-300:])

shutil.rmtree(TMP, ignore_errors=True)
print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
