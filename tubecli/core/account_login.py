"""Đăng nhập tài khoản Google trong Keychain vào hồ sơ trình duyệt — cho trình kết nối MCP (13/12/2026).

User: «ghi lại công cụ login ixbrowser vào mcp». Trước đó việc này làm tay bằng script: tạo hồ sơ ixBrowser có proxy của
tài khoản, gán tài khoản vào hồ sơ, mở hồ sơ, đăng nhập (mật khẩu + mã 2FA), kiểm email trên myaccount, đọc kênh YouTube,
đóng hồ sơ. Module này gói đúng quy trình đó thành một việc chạy nền (mỗi tài khoản vài phút, quá trần ~100 s của relay
cloud ⇒ kiểu start + status như drive_backup).

Bí mật (mật khẩu, khoá 2FA, email khôi phục, proxy có mật khẩu) đọc thẳng từ két TRONG tiến trình và chỉ đi tới:
config.json của hồ sơ (như nút «Assign» của Keychain), stdin của node account_login.mjs, API ixBrowser trên máy.
Không bao giờ vào job / kết quả / nhật ký — log của node cũng lọc trước khi giữ.
"""
import asyncio
import json
import logging
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
from typing import Any, Callable, Dict, List, Optional, Tuple

logger = logging.getLogger("AccountLogin")

PROVIDERS = ("auto", "tubecli", "ixbrowser")
MAX_ACCOUNTS = 50
NODE_TIMEOUT_S = 7 * 60          # account_login.mjs tự bỏ ở 6 phút
IX_DEFAULT_API = "http://127.0.0.1:53200"
IX_GOOGLE_SITE_ID = 21           # «trang tuỳ chỉnh» của ixBrowser (mở site_url) — SDK: DEFAULT_SITE_ID_CUSTOM_PAGE
RESULT_MARK = "@@RESULT@@"
_SENSITIVE = re.compile(r"secret|password|passwd|totp|2fa|otp|recovery|proxy", re.I)

_LOCK = threading.Lock()
_JOBS: Dict[str, Dict[str, Any]] = {}
_TASKS: Dict[str, "asyncio.Task"] = {}


class LoginRefused(Exception):
    """Lời gọi không hợp lệ — câu tiếng Anh đưa thẳng cho agent."""


# ── Tài khoản ─────────────────────────────────────────────────────────────────

def resolve_accounts(store, accounts: List[str], group: str = "") -> List[Dict[str, Any]]:
    """Tài khoản Google trong két theo id / email, hoặc cả một nhóm. Trả bản KHÔNG bí mật (store.list)."""
    allg = store.list("google")
    wanted = [str(x).strip() for x in accounts or [] if str(x).strip()]
    group = str(group or "").strip()
    if not wanted and not group:
        raise LoginRefused("Name the accounts (emails or Keychain ids) or a Keychain group.")
    picked: List[Dict[str, Any]] = []
    if group:
        rows = [a for a in allg if (a.get("group") or "").strip().lower() == group.lower()]
        if not rows:
            raise LoginRefused(f"Keychain group '{group}' has no Google account.")
        picked += rows
    others = store.list() if wanted else []
    for w in wanted:
        lw = w.lower()
        hit = next((a for a in allg if a.get("id") == w or (a.get("username") or "").strip().lower() == lw), None)
        if hit is None:
            other = next((a for a in others if a.get("id") == w or (a.get("username") or "").strip().lower() == lw), None)
            if other is not None:
                raise LoginRefused(f"'{w}' is a {other.get('platform')} account — only Google accounts sign in here.")
            raise LoginRefused(f"No Google account '{w}' in the Keychain (see keychain_accounts).")
        picked.append(hit)
    out, seen = [], set()
    for a in picked:
        if a["id"] not in seen:
            seen.add(a["id"])
            out.append(a)
    if len(out) > MAX_ACCOUNTS:
        raise LoginRefused(f"{len(out)} accounts — at most {MAX_ACCOUNTS} per run.")
    no_pw = [a.get("username") or a["id"] for a in out if not a.get("has_secret")]
    if no_pw:
        raise LoginRefused("No password saved for: " + ", ".join(no_pw) + ". Save it first (keychain_save).")
    return out


# ── Hồ sơ ─────────────────────────────────────────────────────────────────────

def _profiles_dir() -> str:
    from tubecli.extensions.browser.profile_manager import PROFILES_DIR
    return str(PROFILES_DIR)


def _external(name: str) -> Dict[str, Any]:
    try:
        with open(os.path.join(_profiles_dir(), name, "config.json"), encoding="utf-8") as f:
            ext = (json.load(f) or {}).get("external")
        return ext if isinstance(ext, dict) else {}
    except (OSError, ValueError):
        return {}


def _alive_profiles(acc: Dict[str, Any]) -> List[str]:
    from tubecli.extensions.browser.profile_manager import get_profile
    names = ([acc.get("profile")] if acc.get("profile") else []) + list(acc.get("profiles") or [])
    return [n for n in dict.fromkeys(names) if n and get_profile(n)]


def _ix_placeholder(ix_id: str) -> str:
    base = _profiles_dir()
    try:
        names = os.listdir(base)
    except OSError:
        return ""
    for n in names:
        ext = _external(n)
        if ext.get("provider") == "ixbrowser" and str(ext.get("id")) == str(ix_id):
            return n
    return ""


def _ix_api_url() -> str:
    try:
        from tubecli.config import EXTENSIONS_DATA_DIR
        with open(os.path.join(str(EXTENSIONS_DATA_DIR), "ixbrowser", "settings.json"), encoding="utf-8") as f:
            url = (json.load(f) or {}).get("api_url") or ""
    except Exception:
        url = ""
    return (str(url).strip().rstrip("/") or IX_DEFAULT_API)


def _ix_call(action: str, body: Dict[str, Any]) -> Any:
    """API cục bộ của ixBrowser — KHÔNG đi qua proxy hệ thống."""
    req = urllib.request.Request(f"{_ix_api_url()}/api/v2/{action}", data=json.dumps(body).encode("utf-8"),
                                 method="POST", headers={"Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=30) as r:
            out = json.loads(r.read().decode("utf-8"))
    except OSError as e:
        raise LoginRefused(f"ixBrowser does not answer at {_ix_api_url()} — open the ixBrowser app ({e}).") from None
    err = (out or {}).get("error") or {}
    if err.get("code") not in (0, None):
        raise LoginRefused(f"ixBrowser {action}: {err.get('message') or err.get('code')}")
    return (out or {}).get("data")


IX_CALL: Callable[[str, Dict[str, Any]], Any] = _ix_call


def _proxy_is_socks5(host: str, port: int, timeout: float = 4.0) -> bool:
    """Proxy trong két hay để dạng host:port:user:pass không ghi giao thức — hỏi thử bằng lời chào SOCKS5.
    (13/12/2026: proxy nhóm «ixbrowser» là SOCKS5 có mật khẩu; đoán HTTP thì ixBrowser mở ra không vào mạng.)"""
    try:
        with socket.create_connection((host, int(port)), timeout=timeout) as s:
            s.settimeout(timeout)
            s.sendall(b"\x05\x01\x02")
            return s.recv(2)[:1] == b"\x05"
    except OSError:
        return False


PROXY_IS_SOCKS5: Callable[[str, int], bool] = _proxy_is_socks5


def _ix_proxy_config(raw: str) -> Dict[str, Any]:
    raw = str(raw or "").strip()
    if not raw:
        # Không proxy = chế độ «tuỳ chỉnh» (2) kiểu «direct». proxy_mode 3 là «proxy ĐÃ MUA» của ixBrowser, đòi proxy_id
        # (18/12/2026, thử thật: «Proxy id cannot be empty») — hằng số theo SDK chính thức ixbrowser-local-api 1.2.9.
        return {"proxy_mode": 2, "proxy_type": "direct"}
    from tubecli.extensions.browser.routes import parse_proxy
    px = parse_proxy(raw if "://" in raw else "socks5://" + raw)
    if not px:
        raise LoginRefused("The proxy is not a valid host:port[:user:pass].")
    scheme = px["scheme"] if "://" in raw and px.get("scheme_known") else (
        "socks5" if PROXY_IS_SOCKS5(px["host"], px["port"]) else "http")
    return {"proxy_mode": 2, "proxy_type": "socks5" if scheme.startswith("socks") else scheme,
            "proxy_ip": px["host"], "proxy_port": str(px["port"]),
            "proxy_user": px.get("user") or "", "proxy_password": px.get("password") or ""}


async def _ix_profile(store, acc: Dict[str, Any], call) -> Tuple[str, bool]:
    """Hồ sơ ixBrowser cho tài khoản: dùng lại hồ sơ tên = email nếu có, không thì tạo (proxy + nhóm theo két), rồi
    nhờ extension ixBrowser đồng bộ để có hồ sơ giữ chỗ trong TubeCLI. Trả (tên hồ sơ TubeCLI, vừa tạo?)."""
    st, _ = await call("GET", "/api/v1/ixbrowser/status", None)
    if st == 404:
        raise LoginRefused("The ixBrowser extension is not installed on this server — install «ixBrowser» from the "
                           "Market (market_install), or use provider \"tubecli\".")
    email = (acc.get("username") or "").strip()
    existing: Dict[str, Any] = {}
    page = 1
    while True:
        d = await asyncio.to_thread(IX_CALL, "profile-list", {"page": page, "limit": 100}) or {}
        for it in d.get("data") or []:
            existing.setdefault((it.get("name") or "").strip().lower(), it.get("profile_id"))
        if page * 100 >= int(d.get("total") or 0) or page >= 50:
            break
        page += 1
    pid = existing.get(email.lower())
    created = False
    if pid is None:
        full = store.get(acc["id"], reveal=True) or {}
        proxy_cfg = await asyncio.to_thread(_ix_proxy_config, full.get("proxy") or "")
        gid = await asyncio.to_thread(_ix_group_id, (acc.get("group") or "").strip() or "TubeCLI")
        body = {"name": email, "site_id": IX_GOOGLE_SITE_ID, "site_url": "https://accounts.google.com/",
                "note": "TubeCLI Keychain: " + email, "proxy_config": proxy_cfg}
        if gid is not None:
            body["group_id"] = gid
        pid = await asyncio.to_thread(IX_CALL, "profile-create", body)
        if isinstance(pid, dict):
            pid = pid.get("profile_id") or pid.get("id")
        created = True
    return await _ix_bring_in(pid, call), created


def _ix_group_id(gname: str) -> Optional[Any]:
    """id nhóm ixBrowser tên gname — chưa có thì tạo."""
    groups = (IX_CALL("group-list", {"page": 1, "limit": 200}) or {}).get("data") or []
    gid = next((g.get("id") for g in groups if g.get("title") == gname), None)
    if gid is None:
        IX_CALL("group-create", {"title": gname, "sort": 0})
        groups = (IX_CALL("group-list", {"page": 1, "limit": 200}) or {}).get("data") or []
        gid = next((g.get("id") for g in groups if g.get("title") == gname), None)
    return gid


async def _ix_bring_in(pid: Any, call) -> str:
    """Hồ sơ ixBrowser pid → tên hồ sơ giữ chỗ trong TubeCLI (nhờ extension ixBrowser đồng bộ nếu chưa có)."""
    name = _ix_placeholder(str(pid))
    if not name:
        st, body = await call("POST", "/api/v1/ixbrowser/sync", None)
        if st >= 400:
            raise LoginRefused(f"ixBrowser profile {pid} was made, but syncing it into TubeCLI failed: "
                               f"{str(body)[:200]}")
        name = _ix_placeholder(str(pid))
    if not name:
        raise LoginRefused(f"ixBrowser profile {pid} did not come into TubeCLI after a sync — the ixBrowser extension "
                           "may sync only some groups (its settings page).")
    return name


async def create_ix_profile(name: str, proxy: str, group: str, call) -> str:
    """Tạo MỘT hồ sơ mới trong app ixBrowser (form «+ Profile», 18/12/2026) — vân tay do ixBrowser lo, proxy có mật khẩu
    dùng được (ixBrowser tự đăng nhập proxy) — rồi đồng bộ về TubeCLI. Trả tên hồ sơ giữ chỗ trong TubeCLI."""
    st, _ = await call("GET", "/api/v1/ixbrowser/status", None)
    if st == 404:
        raise LoginRefused("The ixBrowser extension is not installed on this server — install «ixBrowser» from the Market.")
    name = str(name or "").strip()[:60]
    if not name:
        raise LoginRefused("Enter a profile name.")
    proxy_cfg = await asyncio.to_thread(_ix_proxy_config, proxy or "")
    gid = await asyncio.to_thread(_ix_group_id, str(group or "").strip()[:60] or "TubeCLI")
    body = {"name": name, "site_id": IX_GOOGLE_SITE_ID, "site_url": "https://www.google.com/",
            "note": "Made in TubeCLI", "proxy_config": proxy_cfg}
    if gid is not None:
        body["group_id"] = gid
    pid = await asyncio.to_thread(IX_CALL, "profile-create", body)
    if isinstance(pid, dict):
        pid = pid.get("profile_id") or pid.get("id")
    if pid in (None, ""):
        raise LoginRefused("ixBrowser did not return the new profile's id.")
    return await _ix_bring_in(pid, call)


async def ensure_profile(store, acc: Dict[str, Any], provider: str, call) -> Tuple[str, bool, bool]:
    """(tên hồ sơ, vừa tạo?, là hồ sơ ixBrowser?) — hồ sơ đang gắn với tài khoản thì dùng lại."""
    alive = await asyncio.to_thread(_alive_profiles, acc)
    ix = [n for n in alive if _external(n).get("provider") == "ixbrowser"]
    own = [n for n in alive if not _external(n)]
    if provider == "ixbrowser":
        if ix:
            return ix[0], False, True
        name, created = await _ix_profile(store, acc, call)
        return name, created, True
    if provider == "tubecli":
        if own:
            return own[0], False, False
    elif alive:
        return alive[0], False, bool(ix and alive[0] in ix)
    from tubecli.extensions.keychain import routes as KR
    from fastapi import HTTPException
    try:
        r = await asyncio.to_thread(KR.ensure_profile_for_account, acc["id"])
    except HTTPException as e:
        raise LoginRefused(str(e.detail)) from None
    if _external(r["profile"]):                       # hồ sơ chính của tài khoản là hồ sơ ngoài
        if provider == "tubecli":
            raise LoginRefused("The account's main profile is an external one — remove it in the Keychain first.")
        return r["profile"], False, _external(r["profile"]).get("provider") == "ixbrowser"
    return r["profile"], bool(r.get("created")), False


def assign(store, acc_id: str, profile: str) -> Dict[str, Any]:
    """Ghi tài khoản vào hồ sơ (như POST /keychain/accounts/{id}/assign). Trả bản ĐẦY ĐỦ (có bí mật) cho node."""
    from tubecli.extensions.browser.profile_manager import update_profile
    full = store.get(acc_id, reveal=True) or {}
    cred = {"email": full.get("username") or "", "password": full.get("secret") or "",
            "recoveryEmail": full.get("recovery") or "", "twoFactorCodes": full.get("totp") or ""}
    update_profile(profile, google_account=cred)
    store.update(acc_id, {"profiles": list(dict.fromkeys((full.get("profiles") or []) + [profile]))})
    return cred


# ── Node ──────────────────────────────────────────────────────────────────────

def _browser_dir() -> str:
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "extensions", "browser")


def _clean_log(text: str, secrets: List[str], keep: int = 12) -> List[str]:
    out = []
    for ln in (text or "").splitlines():
        ln = ln.strip()
        if not ln or ln.startswith(RESULT_MARK) or _SENSITIVE.search(ln):
            continue
        for s in secrets:
            if s and len(s) >= 4:
                ln = ln.replace(s, "***")
        out.append(ln[:240])
    return out[-keep:]


def _run_node(payload: Dict[str, Any]) -> Tuple[Dict[str, Any], List[str]]:
    node = shutil.which("node")
    if not node:
        return {"ok": False, "error": "Node.js is not installed on this server", "stage": "start"}, []
    from tubecli import config
    env = dict(os.environ, TUBECLI_PORT=str(config.get_api_port()))
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    secrets = [str(payload.get(k) or "") for k in ("password", "twoFactorCodes", "recoveryEmail")]
    try:
        p = subprocess.run([node, os.path.join(_browser_dir(), "account_login.mjs")], input=json.dumps(payload),
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=NODE_TIMEOUT_S,
                           cwd=_browser_dir(), env=env, creationflags=flags)
        out, err = p.stdout or "", p.stderr or ""
    except subprocess.TimeoutExpired as e:
        out = e.stdout if isinstance(e.stdout, str) else ""
        return ({"ok": False, "error": f"the sign-in worker did not finish in {NODE_TIMEOUT_S // 60} minutes",
                 "stage": "timeout"}, _clean_log(out, secrets))
    res: Dict[str, Any] = {}
    for ln in out.splitlines():
        if ln.startswith(RESULT_MARK):
            try:
                res = json.loads(ln[len(RESULT_MARK):].strip())
            except ValueError:
                pass
    if not res:
        res = {"ok": False, "error": "the sign-in worker stopped without a result", "stage": "start"}
    return res, _clean_log(out + "\n" + err, secrets)


RUN_NODE: Callable[[Dict[str, Any]], Tuple[Dict[str, Any], List[str]]] = _run_node


# ── Việc nền ──────────────────────────────────────────────────────────────────

def start(store, accounts: List[str], group: str, provider: str, youtube: bool, call,
          spawn: Optional[Callable[[Any], Any]] = None) -> Dict[str, Any]:
    """Tạo việc đăng nhập và chạy nền trên event loop hiện tại. Gọi từ trong coroutine."""
    provider = (provider or "auto").strip().lower()
    if provider not in PROVIDERS:
        raise LoginRefused(f"provider must be one of: {', '.join(PROVIDERS)}")
    rows = resolve_accounts(store, accounts, group)
    with _LOCK:
        busy = next((j for j in _JOBS.values() if j.get("status") in ("queued", "running")), None)
        if busy:
            raise LoginRefused(f"Sign-in run {busy['id']} is still going ({busy.get('done', 0)} of "
                               f"{busy.get('total', 0)}). One run at a time — follow it with browser_login_status.")
        job = {"id": "lg_" + uuid.uuid4().hex[:10], "status": "queued", "provider": provider, "youtube": bool(youtube),
               "total": len(rows), "done": 0, "signed_in": 0, "failed": 0, "current": "", "started_at": time.time(),
               "finished_at": 0,
               "accounts": [{"id": a["id"], "email": a.get("username") or "", "group": a.get("group") or "",
                             "status": "pending", "profile": "", "profile_created": False, "stage": "", "error": "",
                             "already_signed_in": None, "youtube": None, "log": []} for a in rows]}
        _JOBS[job["id"]] = job
    coro = _run(job, store, call)
    task = (spawn or asyncio.get_running_loop().create_task)(coro)
    _TASKS[job["id"]] = task
    return job


async def _run(job: Dict[str, Any], store, call) -> None:
    job["status"] = "running"
    try:
        for row in job["accounts"]:
            job["current"] = row["email"]
            row["status"] = "running"
            try:
                await _one(job, row, store, call)
            except LoginRefused as e:
                row["error"] = str(e)
            except Exception as e:          # một tài khoản lỗi không dừng cả lượt
                logger.exception("[AccountLogin] %s", row["email"])
                row["error"] = f"{type(e).__name__}: {str(e)[:200]}"
            row["status"] = "signed_in" if row.get("signed_in") else "failed"
            job["done"] += 1
            job["signed_in" if row["status"] == "signed_in" else "failed"] += 1
        job["status"] = "finished"
    finally:
        job["current"] = ""
        job["finished_at"] = time.time()
        if job["status"] != "finished":
            job["status"] = "stopped"
        _TASKS.pop(job["id"], None)


async def _one(job: Dict[str, Any], row: Dict[str, Any], store, call) -> None:
    acc = next((a for a in store.list("google") if a.get("id") == row["id"]), None)
    if acc is None:
        raise LoginRefused("the account was removed from the Keychain")
    row["stage"] = "profile"
    profile, created, is_ix = await ensure_profile(store, acc, job["provider"], call)
    row.update(profile=profile, profile_created=created)
    row["stage"] = "assign"
    cred = await asyncio.to_thread(assign, store, acc["id"], profile)
    row["stage"] = "sign-in"
    payload = dict(cred, profile=profile, profilesDir=_profiles_dir(), youtube=job["youtube"],
                   warmup=bool(created and is_ix))
    res, log = await asyncio.to_thread(RUN_NODE, payload)
    payload.clear()
    row["signed_in"] = bool(res.get("signedIn"))
    row["already_signed_in"] = res.get("alreadySignedIn")
    row["stage"] = res.get("stage") or row["stage"]
    row["error"] = "" if row["signed_in"] else (res.get("error") or "not signed in")
    if not row["signed_in"]:
        row["log"] = log
    yt = res.get("youtube") or {}
    if yt.get("checked"):
        chans = [c for c in yt.get("channels") or [] if isinstance(c, dict)]
        row["youtube"] = {"channels": [{k: str(c.get(k) or "")[:200] for k in ("name", "handle", "id")} for c in chans]}
        try:
            from tubecli.extensions.keychain import channels as CH
            await asyncio.to_thread(CH.note_browser, store, row["email"], profile, chans, True)
        except Exception as e:
            row["youtube"]["note"] = f"could not save to the Keychain channel table: {e}"[:200]
    elif yt.get("error"):
        row["youtube"] = {"error": str(yt["error"])[:200]}


def get(job_id: str = "") -> Dict[str, Any]:
    with _LOCK:
        jobs = list(_JOBS.values())
    if not jobs:
        raise LoginRefused("No sign-in run has been started on this server since TubeCLI started.")
    if job_id:
        hit = next((j for j in jobs if j["id"] == str(job_id).strip()), None)
        if not hit:
            raise LoginRefused(f"No sign-in run '{job_id}'. Known: " + ", ".join(j["id"] for j in jobs[-10:]))
        return hit
    return max(jobs, key=lambda j: j.get("started_at") or 0)


def summary(job: Dict[str, Any]) -> Dict[str, Any]:
    keys = ("id", "status", "provider", "youtube", "total", "done", "signed_in", "failed", "current")
    out = {k: job.get(k) for k in keys}
    end = job.get("finished_at") or time.time()
    out["elapsed_s"] = int(end - (job.get("started_at") or end))
    out["accounts"] = []
    for r in job.get("accounts") or []:
        a = {"email": r["email"], "status": r["status"], "profile": r["profile"]}
        if r.get("profile_created"):
            a["profile_created"] = True
        if r["status"] in ("running",):
            a["stage"] = r.get("stage")
        if r.get("error"):
            a["error"] = r["error"]
            a["stage"] = r.get("stage")
        if r.get("already_signed_in"):
            a["already_signed_in"] = True
        if r.get("youtube") is not None:
            a["youtube"] = r["youtube"]
        if r.get("log"):
            a["log"] = r["log"]
        out["accounts"].append(a)
    return out
