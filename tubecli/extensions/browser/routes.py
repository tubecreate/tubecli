"""
Browser Extension — API routes.
"""
from fastapi import APIRouter, HTTPException, Request, File, UploadFile, Form
from pydantic import BaseModel
from typing import Optional, List, Any, Dict
import os
import re
import sys
import platform
import json
import subprocess

try:
    from tubecli.core import proc as _proc
except ImportError:                      # bản cài cũ chưa có core/proc.py
    class _proc:                         # noqa: N801 — thay chỗ, giữ đúng API
        """Chỗ đứng thay khi hot-patch mang file này tới trước core/proc.py.

        Thiếu module thì hậu quả cũ là CẢ extension chết vì ImportError — nặng hơn
        hẳn thứ nó đi sửa (cửa sổ đen của node.exe). Không ẩn được thì cứ để hiện.
        """

        CREATE_NO_WINDOW = 0x08000000
        CREATE_NEW_PROCESS_GROUP = 0x00000200

        @staticmethod
        def hidden_kwargs(extra_flags=0, windows=None):
            import os as _os
            import subprocess as _sp
            if windows is None:
                windows = _os.name == "nt"
            if not windows:
                return {}
            return {"creationflags": getattr(_sp, "CREATE_NO_WINDOW", 0x08000000) | extra_flags}
import threading
import asyncio
from pathlib import Path

# Note: psutil and requests are imported lazily inside handlers to avoid
# preventing route registration when these packages aren't installed.

from .profile_manager import list_profiles, create_profile, get_profile, update_profile, delete_profile, get_fingerprint, reset_fingerprint, refresh_fingerprint
# Trình duyệt ngoài (ixBrowser…). Bản vá nóng chỉ mang routes.py mà thiếu module này
# thì lùi về "không có hồ sơ ngoài nào" thay vì làm cả extension không nạp được.
try:
    from . import external_browser as _external
except ImportError:  # pragma: no cover
    class _external:  # type: ignore
        @staticmethod
        def external_of(_config):
            return None

        @staticmethod
        def close_if_ours(_d, *_a, **_k):
            return False

        @staticmethod
        def probe(_ext, timeout=1.5):
            return None

router = APIRouter(prefix="/api/v1/browser", tags=["browser"])

# Track download processes
download_processes = {}
# Versions the user asked to cancel. Downloads run in a thread, not a subprocess,
# so there is nothing to terminate — the transfer loop checks this instead.
download_cancelled = set()


class ProfileCreateRequest(BaseModel):
    name: str
    proxy: str = ""
    browser_version: str = "latest"
    version: Optional[str] = None  # Compatibility with UI sending 'version'
    tags: List[str] = ["Windows", "Chrome"]
    window_size: Optional[dict] = None   # {"width": 1920, "height": 1080}
    chrome_version: Optional[str] = ""
    # Lấy proxy từ KHO thay cho chuỗi `proxy` (26/10/2026). Rỗng = nhập tay như cũ.
    proxy_kho: str = ""
    proxy_rotate_minutes: int = 0
    # Trình duyệt GỐC của máy làm nhân (18/12/2026): «chrome», «edge», «brave», «vivaldi», «chromium» — xem
    # GET /engine/versions → local_browsers. Rỗng = ShardX/BAS như cũ.
    local_browser: str = ""
    # Tạo hồ sơ MỚI trong app ixBrowser (18/12/2026) rồi đồng bộ về — cần extension ixBrowser + app đang mở.
    # ix_group = tên nhóm trong ixBrowser (chưa có thì tạo; rỗng = «TubeCLI»).
    ixbrowser: bool = False
    ix_group: str = ""

class ProfileUpdateRequest(BaseModel):
    proxy: Optional[str] = None
    browser_version: Optional[str] = None
    version: Optional[str] = None # Compatibility with UI
    tags: Optional[List[str]] = None
    notes: Optional[str] = None
    google_account: Optional[Any] = None  # Can be raw string or dict
    facebook_account: Optional[Any] = None
    tiktok_account: Optional[Any] = None
    x_account: Optional[Any] = None
    discord_account: Optional[Any] = None
    telegram_account: Optional[Any] = None
    window_size: Optional[dict] = None   # {"width": int, "height": int}
    # None = không đụng; "" = về nhập tay; tên kho = lấy proxy từ kho đó (26/10/2026).
    proxy_kho: Optional[str] = None
    proxy_rotate_minutes: Optional[int] = None
    chrome_version: Optional[str] = None

class LaunchRequest(BaseModel):
    profile: str
    prompt: str = ""
    # No start page by default. Opening a profile by hand always forced a
    # navigation to google.com, and on the ShardX engine that navigation cannot
    # be driven over the automation channel at all: it timed out and left the
    # first tab spinning. The profile opens its own start pages anyway, and a
    # caller that genuinely needs a page (an OAuth callback) still passes one.
    url: str = ""
    headless: bool = False
    manual: bool = True
    # Empty = "caller has no opinion"; spawn() resolves it against the
    # default browser AI and then the user's default AI.
    ai_model: str = ""
    context: Optional[dict] = None

class StopRequest(BaseModel):
    profile: str
    # Mặc định dọn triệt để: tìm theo thư mục profile nên bắt được cả tiến trình mồ
    # côi còn sót sau khi TubeCLI restart. force=False giữ hành vi cũ (chỉ dừng cái
    # đang theo dõi trong RAM).
    force: bool = True


@router.get("/profiles")
async def api_list_profiles(request: Request):
    from .profile_manager import list_profiles
    from . import shardx_runtime as sx
    profiles = await asyncio.to_thread(list_profiles)
    # SHAREE (cookie guest) chỉ được thấy hồ sơ TRONG NHÓM được chia sẻ, và mỗi
    # hồ sơ chỉ còn phần vô hại: tên + chip đăng nhập + có-proxy-hay-không.
    # Bản cũ trả nguyên danh sách CẢ MÁY kèm google_account/notes/chuỗi proxy —
    # allowlist chỉ chặn điều khiển, còn metadata thì lộ sạch qua endpoint này.
    gscope = getattr(request.state, "guest_scope", None)
    if gscope is not None:
        allowed = set(str(x) for x in (gscope.get("profiles") or []))
        profiles = [{
            "name": p.get("name"),
            "logins": p.get("logins") or [],
            "proxy": bool(p.get("proxy")),
        } for p in profiles
            if isinstance(p, dict) and p.get("name") in allowed]
    else:
        # Nhân mỗi hồ sơ SẼ chạy + Chrome nó khai — card hồ sơ trên Flow in ra, và
        # báo khi có nhân mới. Tính chung một ngữ cảnh (không chạm mạng) cho cả
        # danh sách. Hỏng thì bỏ qua: danh sách hồ sơ không được chết vì phần phụ.
        try:
            ctx = await asyncio.to_thread(sx.engine_context)
            for p in profiles:
                if isinstance(p, dict) and not p.get("external"):
                    p.update(sx.profile_engine_info(p.get("browser_version"), ctx))
        except Exception as e:
            print(f"[browser] engine info for profile list failed: {e}")
    # The page needs to know the host to decide what to show. A BAS key is
    # meaningless where BAS cannot run, and launching a window on the machine only
    # makes sense where there is a display — on a headless server or in a container
    # that button could never do anything.
    return {
        "profiles": profiles,
        "platform": {
            "os": sys.platform,
            "bas_available": sx.supports_bas(),
            "can_open_window": _has_display(),
        },
    }


def _has_display() -> bool:
    """Whether a browser window could appear on this machine at all."""
    if sys.platform in ("win32", "darwin"):
        return True
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))

@router.post("/profiles")
async def api_create_profile(req: ProfileCreateRequest, request: Request = None):
    from .profile_manager import create_profile
    # proxy_kho (26/10/2026): chọn proxy ít hồ sơ dùng nhất NGAY lúc tạo để config.json có proxy từ đầu.
    # Kho sai / rỗng thì từ chối TRƯỚC khi tạo thư mục — tạo xong mới báo là để lại hồ sơ mở trần.
    from . import proxy_pool as pool
    kho = (req.proxy_kho or "").strip()
    proxy = req.proxy
    if kho:
        problem = pool.kho_problem(kho)
        if problem:
            raise HTTPException(400, problem)
        proxy = (pool.distribute(kho, 1) or [None])[0] or ""
    if req.ixbrowser:
        # Proxy (kể cả có mật khẩu, kể cả lấy từ Kho) nằm trong hồ sơ ixBrowser — ixBrowser tự đăng nhập proxy.
        if not _ix_create_supported():
            raise HTTPException(400, "Update TubeCLI to create ixBrowser profiles from here.")
        from tubecli.core import account_login as AL
        from tubecli.extensions.keychain import channels as CH
        if request is None:
            raise HTTPException(400, "ixBrowser profiles are made through the HTTP API.")
        try:
            ix_name = await AL.create_ix_profile(req.name, proxy, req.ix_group, CH.app_caller(request.app))
        except AL.LoginRefused as e:
            raise HTTPException(400, str(e))
        from .profile_manager import get_profile
        return {"status": "created", "profile": {"name": ix_name, **(await asyncio.to_thread(get_profile, ix_name) or {})}}
    local = (req.local_browser or "").strip()
    if local:
        from . import local_browsers as LB
        if not LB.resolve(local):
            raise HTTPException(400, f"{local} is not installed on this server")
        problem = LB.proxy_problem(proxy)
        if problem:
            raise HTTPException(400, problem)
    try:
        # Map 'version' to 'browser_version' if needed
        version = req.version or req.browser_version
        profile = await asyncio.to_thread(
            create_profile,
            req.name,
            proxy=proxy,
            browser_version=version,
            tags=req.tags,
            window_size=req.window_size,
            chrome_version=req.chrome_version or "",
            **({"local_browser": local} if local else {}),
        )
    except ValueError as e:
        raise HTTPException(409, str(e))
    if kho:
        profile = await asyncio.to_thread(
            update_profile, profile["name"], proxy_kho=kho,
            proxy_rotate_minutes=pool.clamp_rotate(req.proxy_rotate_minutes),
            proxy_assigned_at=int(time.time())) or profile
    return {"status": "created", "profile": profile}

@router.get("/profiles/{name}")
async def api_get_profile(name: str):
    from .profile_manager import get_profile
    profile = await asyncio.to_thread(get_profile, name)
    if not profile:
        raise HTTPException(404, f"Profile '{name}' not found")
    return profile

@router.put("/profiles/{name}")
async def api_update_profile(name: str, req: ProfileUpdateRequest):
    from .profile_manager import update_profile
    data = req.model_dump(exclude_none=True)
    if "version" in data and "browser_version" not in data:
        data["browser_version"] = data.pop("version")
    
    # Parse account strings -> JSON if needed
    for act_key in ("google_account", "facebook_account", "tiktok_account", "x_account", "discord_account", "telegram_account"):
        if act_key in data and isinstance(data[act_key], str):
            raw = data[act_key].strip()
            if raw:
                # Split by pipe or tab
                parts = raw.split("|") if "|" in raw else raw.split("\t")
                parts = [p.strip() for p in parts if p.strip()]
                data[act_key] = {
                    "email": parts[0] if len(parts) > 0 else "",
                    "password": parts[1] if len(parts) > 1 else "",
                    "recoveryEmail": parts[2] if len(parts) > 2 else "",
                    "twoFactorCodes": parts[3] if len(parts) > 3 else "",
                }
            else:
                data[act_key] = None
    
    # proxy_kho (26/10/2026): "" = về nhập tay; tên kho = lấy proxy từ kho đó. Gắn kho thì BỎ chuỗi proxy
    # client gửi kèm (ô proxy lúc đó chỉ để xem) — refresh_profile_proxy bên dưới tự chọn trong kho.
    from . import proxy_pool as pool
    if "proxy_kho" in data:
        kho = str(data.get("proxy_kho") or "").strip()
        data["proxy_kho"] = kho
        if kho:
            problem = pool.kho_problem(kho)
            if problem:
                raise HTTPException(400, problem)
            data.pop("proxy", None)
        else:
            data["proxy_rotate_minutes"] = 0
    if "proxy_rotate_minutes" in data:
        data["proxy_rotate_minutes"] = pool.clamp_rotate(data["proxy_rotate_minutes"])
    # Hồ sơ trình duyệt gốc (18/12/2026): nhân là chính trình duyệt trên máy — không đổi sang ShardX/BAS (và
    # ngược lại: hồ sơ thường không đổi thành «local:» được, phải tạo hồ sơ mới); proxy có mật khẩu báo ngay lúc lưu.
    from .profile_manager import get_profile as _gp
    _ext = _external.external_of(_gp(name) or {})
    if _ext and _ext.get("kind") == "local":
        data.pop("browser_version", None)
        if data.get("proxy"):
            from . import local_browsers as LB
            problem = LB.proxy_problem(data["proxy"])
            if problem:
                raise HTTPException(400, problem)
    elif str(data.get("browser_version") or "").startswith("local:"):
        raise HTTPException(400, "To use a browser installed on this server, create a new profile with it.")
    profile = await asyncio.to_thread(update_profile, name, **data)
    if not profile:
        raise HTTPException(404, f"Profile '{name}' not found")
    if data.get("proxy_kho"):
        from .profile_manager import _load_config
        await asyncio.to_thread(pool.refresh_profile_proxy, name)
        profile = {"name": name, **(await asyncio.to_thread(_load_config, name))}
    return {"status": "updated", "profile": profile}

@router.delete("/profiles/{name}")
async def api_delete_profile(name: str):
    from .profile_manager import delete_profile
    # Xoá là rmtree cả thư mục hồ sơ (cookie, lịch sử, vân tay) — xoá lúc trình
    # duyệt còn mở thì Chromium ghi tiếp vào một thư mục đã mất (Linux) hoặc xoá
    # dở dang vì file bị khoá (Windows). Bắt dừng phiên trước.
    if await asyncio.to_thread(is_profile_running, name):
        raise HTTPException(409, f"Profile '{name}' is open. Stop its browser first, then delete it.")
    try:
        success = await asyncio.to_thread(delete_profile, name)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if not success:
        raise HTTPException(404, f"Profile '{name}' not found")
    return {"status": "deleted"}

@router.get("/profiles/{name}/fingerprint")
async def api_get_fingerprint(name: str):
    import asyncio
    from .profile_manager import get_fingerprint
    fp = await asyncio.to_thread(get_fingerprint, name)
    if not fp:
        raise HTTPException(404, f"Fingerprint not found or failed to fetch for profile '{name}'")
    return fp

@router.post("/profiles/{name}/fingerprint/reset")
async def api_reset_fingerprint(name: str):
    from .profile_manager import reset_fingerprint
    success = await asyncio.to_thread(reset_fingerprint, name)
    if success:
        return {"status": "reset", "profile": name}
    raise HTTPException(404, f"Fingerprint not found for profile '{name}'")


@router.post("/profiles/{name}/fingerprint/refresh")
async def api_refresh_fingerprint(name: str):
    """Force-fetch a brand new fingerprint from the remote API, replacing any existing one."""
    import asyncio
    from .profile_manager import refresh_fingerprint
    try:
        # Run in thread pool — refresh_fingerprint uses blocking requests.get() with 8MB+ responses
        fp = await asyncio.to_thread(refresh_fingerprint, name)
        if fp:
            return {"status": "refreshed", "profile": name, "fingerprint_keys": list(fp.keys())[:5]}
        raise HTTPException(500, f"Failed to refresh fingerprint for profile '{name}'. API may be unavailable.")
    except HTTPException:
        raise
    except Exception as e:
        print(f"[refresh_fingerprint] Error: {e}")
        raise HTTPException(500, f"Failed to refresh fingerprint for profile '{name}': {str(e)}")


@router.get("/profiles/{name}/cookies")
async def api_get_cookies(name: str):
    """Get cookies.json content for a profile."""
    import os, json
    from .profile_manager import PROFILES_DIR
    cookie_path = os.path.join(PROFILES_DIR, name, "cookies.json")
    if not os.path.exists(cookie_path):
        return {"cookies": [], "count": 0}
    try:
        with open(cookie_path, "r", encoding="utf-8") as f:
            cookies = json.load(f)
        return {"cookies": cookies, "count": len(cookies) if isinstance(cookies, list) else 0}
    except Exception as e:
        raise HTTPException(500, f"Failed to read cookies: {e}")

@router.post("/profiles/{name}/cookies")
async def api_import_cookies(name: str, request: Request):
    """Import cookies.json for a profile."""
    import os, json
    from .profile_manager import PROFILES_DIR
    profile_path = os.path.join(PROFILES_DIR, name)
    if not os.path.isdir(profile_path):
        raise HTTPException(404, f"Profile '{name}' not found")
    try:
        body = await request.json()
        cookies = body.get("cookies", body) if isinstance(body, dict) else body
        if not isinstance(cookies, list):
            cookies = [cookies]
        cookie_path = os.path.join(profile_path, "cookies.json")
        with open(cookie_path, "w", encoding="utf-8") as f:
            json.dump(cookies, f, indent=2, ensure_ascii=False)
        return {"status": "imported", "count": len(cookies)}
    except Exception as e:
        raise HTTPException(500, f"Failed to import cookies: {e}")

# ── Cookie theo NHÀ CUNG CẤP — xuất/nhập từ phiên trình duyệt đang chạy ──────
# open.js không nạp cookies.json khi mở, nên cookie chỉ sống trong SESSION. Ta
# đọc/ghi cookie THẬT qua CDP (cookie_tool.cjs nối vào phiên live). Nhóm theo
# nhà cung cấp bằng hậu tố domain — người dùng chọn Google/YouTube/FB/TikTok/X.
_COOKIE_PROVIDERS = {
    "google":   [".google.com", "accounts.google.com", "myaccount.google.com", ".gstatic.com"],
    "youtube":  [".youtube.com", "youtube.com", "studio.youtube.com", ".googlevideo.com", ".ytimg.com"],
    "facebook": [".facebook.com", "facebook.com", ".fbcdn.net", ".messenger.com"],
    "tiktok":   [".tiktok.com", "tiktok.com", ".tiktokcdn.com", ".byteoversea.com"],
    "x":        [".x.com", "x.com", ".twitter.com", "twitter.com", ".twimg.com"],
}


def _provider_of(domain):
    """Cookie domain -> tên nhà cung cấp (hoặc None). Khớp hậu tố, ưu tiên cụ
    thể trước: youtube trước google vì .youtube.com không thuộc google."""
    d = str(domain or "").lower().lstrip(".")
    for prov in ("youtube", "facebook", "tiktok", "x", "google"):
        for suf in _COOKIE_PROVIDERS[prov]:
            base = suf.lstrip(".")
            if d == base or d.endswith("." + base):
                return prov
    return None


def _live_cdp_port(name):
    """Cổng CDP của phiên live trên profile này, dùng CHÍNH nguồn mà script runner
    dùng: preview_cdp.json (đã kiểm profile/pid/alive) trước, DevToolsActivePort
    thô sau. Trước đây cookie chỉ đọc file thô — mà preview không phải lúc nào
    cũng ghi nó ở đúng chỗ, nên đọc được cookie thất bại dù browser đang mở."""
    try:
        from tubecli.extensions.browser_scripts.group_scripts import cdp_port_of
        p = cdp_port_of(name)
        if p:
            return int(p)
    except Exception:
        pass
    port, _mt = _devtools_active_port(name)
    if port and _cdp_alive(port):
        return int(port)
    return 0


def _read_live_cookies(name):
    """Đọc cookie THẬT của phiên đang chạy qua cookie_tool.cjs. Trả (cookies, err).

    err != None nghĩa là không đọc được (thường vì browser chưa mở) — client
    hiện thông báo 'mở trình duyệt trước', không phải lỗi hệ thống."""
    import subprocess, json as _json
    port = _live_cdp_port(name)
    if not port:
        return None, "no_session"
    tool = os.path.join(os.path.dirname(__file__), "cookie_tool.cjs")
    try:
        r = subprocess.run(["node", tool, "--cdp", str(port), "--action", "export"],
                           **_proc.hidden_kwargs(),
                           capture_output=True, text=True, timeout=25)
    except Exception as e:
        return None, str(e)
    out = r.stdout or ""
    i, j = out.find("__COOKIE_RESULT__"), out.find("__COOKIE_END__")
    if i < 0 or j < 0:
        return None, (r.stderr or "parse_failed")[:200]
    try:
        return _json.loads(out[i + len("__COOKIE_RESULT__"):j]), None
    except Exception as e:
        return None, str(e)


@router.get("/profiles/{name}/cookies/providers")
async def api_cookie_providers(name: str):
    """Mỗi nhà cung cấp đang có bao nhiêu cookie trong phiên — để vẽ chip có số."""
    cookies, err = _read_live_cookies(name)
    if err:
        return {"session": False, "reason": err, "providers": {}, "total": 0}
    counts = {p: 0 for p in _COOKIE_PROVIDERS}
    for c in cookies:
        p = _provider_of(c.get("domain"))
        if p:
            counts[p] += 1
    return {"session": True, "providers": counts, "total": len(cookies)}


class CookieExportRequest(BaseModel):
    providers: List[str] = []      # rỗng hoặc ['all'] = tất cả


@router.post("/profiles/{name}/cookies/export")
async def api_cookie_export(name: str, req: CookieExportRequest):
    """Trả về cookie (đã lọc theo nhà cung cấp đã chọn) để client tải file .json."""
    cookies, err = _read_live_cookies(name)
    if err:
        raise HTTPException(409, "Chưa đọc được cookie — hãy mở trình duyệt của hồ sơ này trước.")
    sel = set(p.lower() for p in (req.providers or []))
    if not sel or "all" in sel:
        out = cookies
    else:
        out = [c for c in cookies if _provider_of(c.get("domain")) in sel]
    return {"count": len(out), "cookies": out}


class CookieImportRequest(BaseModel):
    cookies: List[Dict[str, Any]] = []
    providers: List[str] = []      # nếu có: chỉ nhập cookie của các provider này


@router.post("/profiles/{name}/cookies/import")
async def api_cookie_import(name: str, req: CookieImportRequest):
    """Nhập cookie vào phiên đang chạy (MERGE — không xoá cookie khác). Cookie có
    hiệu lực NGAY vì đi thẳng vào session qua CDP."""
    import subprocess, json as _json, tempfile
    port = _live_cdp_port(name)
    if not port:
        raise HTTPException(409, "Hãy mở trình duyệt của hồ sơ này trước khi nhập cookie.")
    cks = req.cookies or []
    sel = set(p.lower() for p in (req.providers or []))
    if sel and "all" not in sel:
        cks = [c for c in cks if _provider_of(c.get("domain")) in sel]
    if not cks:
        raise HTTPException(400, "Không có cookie nào để nhập.")
    tool = os.path.join(os.path.dirname(__file__), "cookie_tool.cjs")
    tf = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8")
    try:
        _json.dump(cks, tf, ensure_ascii=False)
        tf.close()
        r = subprocess.run(["node", tool, "--cdp", str(port), "--action", "import", "--file", tf.name],
                           **_proc.hidden_kwargs(),
                           capture_output=True, text=True, timeout=25)
        out = r.stdout or ""
        i, j = out.find("__COOKIE_RESULT__"), out.find("__COOKIE_END__")
        if i < 0:
            raise HTTPException(500, "Nhập cookie lỗi: " + (r.stderr or "")[:200])
        res = _json.loads(out[i + len("__COOKIE_RESULT__"):j])
        return {"status": "imported", "count": res.get("imported", len(cks))}
    finally:
        try:
            os.unlink(tf.name)
        except Exception:
            pass


# ── Tiện ích Chrome (.crx) nạp vào profile ──────────────────────────────────
# open.js đã có --load-extension (dòng ~1099). Ở đây ta lưu extension đã GIẢI NÉN
# vào <profile>/_extensions/<id>/ và một _index.json ghi bật/tắt. Extension chỉ
# nạp lúc MỞ trình duyệt (giới hạn của Chromium — không hot-load), nên bật/tắt là
# cho lần mở sau. process_manager._build_args đọc danh sách bật rồi truyền path.
def _ext_dir(profile):
    return os.path.join(_profile_storage_dir(profile), "_extensions")


def _ext_index_path(profile):
    return os.path.join(_ext_dir(profile), "_index.json")


def _ext_load_index(profile):
    import json as _json
    try:
        with open(_ext_index_path(profile), encoding="utf-8") as f:
            return _json.load(f)
    except Exception:
        return {}


def _ext_save_index(profile, idx):
    import json as _json
    os.makedirs(_ext_dir(profile), exist_ok=True)
    with open(_ext_index_path(profile), "w", encoding="utf-8") as f:
        _json.dump(idx, f, ensure_ascii=False, indent=2)


def enabled_extension_paths(profile):
    """Đường dẫn các extension ĐANG BẬT của profile — process_manager gọi để
    truyền --load-extension. Bỏ qua thư mục đã mất (index lệch)."""
    idx = _ext_load_index(profile)
    out = []
    for eid, meta in idx.items():
        if not meta.get("enabled", True):
            continue
        d = os.path.join(_ext_dir(profile), eid)
        if os.path.isdir(d) and os.path.exists(os.path.join(d, "manifest.json")):
            out.append(d)
    return out


def _unpack_crx(data, dest):
    """.crx (Cr24 header + chữ ký + zip) HOẶC .zip thuần → giải nén vào dest.
    Tìm magic 'PK' để bỏ phần header của crx rồi coi phần còn lại là zip."""
    import zipfile, io as _io
    idx = data.find(b"PK")
    if idx < 0:
        raise ValueError("Không phải tệp .crx/.zip hợp lệ")
    os.makedirs(dest, exist_ok=True)
    with zipfile.ZipFile(_io.BytesIO(data[idx:])) as z:
        # chặn zip-slip: không cho tên file thoát khỏi dest
        for n in z.namelist():
            p = os.path.realpath(os.path.join(dest, n))
            if not p.startswith(os.path.realpath(dest) + os.sep) and p != os.path.realpath(dest):
                raise ValueError("Tệp trong .crx có đường dẫn không an toàn: " + n)
        z.extractall(dest)


def _read_manifest(dest):
    import json as _json
    try:
        with open(os.path.join(dest, "manifest.json"), encoding="utf-8") as f:
            m = _json.load(f)
        name = m.get("name") or "Extension"
        # name có thể là "__MSG_appName__" (i18n) — không dịch được ở đây, để thô.
        return {"name": str(name)[:80], "version": str(m.get("version") or ""),
                "description": str(m.get("description") or "")[:160]}
    except Exception:
        return {"name": "Extension", "version": "", "description": ""}


@router.get("/profiles/{name}/extensions")
async def api_list_extensions(name: str):
    idx = _ext_load_index(name)
    items = []
    for eid, meta in sorted(idx.items(), key=lambda x: (x[1].get("name") or "").lower()):
        items.append({"id": eid, "name": meta.get("name") or eid,
                      "version": meta.get("version") or "", "enabled": bool(meta.get("enabled", True)),
                      "description": meta.get("description") or ""})
    return {"extensions": items, "count": len(items),
            "note": "Tiện ích áp dụng khi MỞ trình duyệt lần tới."}


@router.post("/profiles/{name}/extensions")
async def api_add_extension(name: str, file: UploadFile = File(...)):
    """Nạp một tệp .crx (hoặc .zip đã giải nén sẵn của extension)."""
    import uuid as _uuid
    if not await run_in_threadpool(lambda: os.path.isdir(_profile_storage_dir(name))):
        raise HTTPException(404, "Không có hồ sơ '%s'" % name)
    data = await file.read()
    if len(data) > 60 * 1024 * 1024:
        raise HTTPException(413, "Tệp extension quá lớn (>60MB).")
    eid = _uuid.uuid4().hex[:12]
    dest = os.path.join(_ext_dir(name), eid)
    try:
        await run_in_threadpool(_unpack_crx, data, dest)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(500, "Giải nén thất bại: " + str(e))
    meta = await run_in_threadpool(_read_manifest, dest)
    if not meta:
        import shutil
        await run_in_threadpool(lambda: shutil.rmtree(dest, ignore_errors=True))
        raise HTTPException(400, "Không đọc được manifest.json — tệp không phải extension hợp lệ.")
    idx = _ext_load_index(name)
    idx[eid] = {"name": meta["name"], "version": meta["version"],
                "description": meta["description"], "enabled": True}
    _ext_save_index(name, idx)
    return {"status": "added", "id": eid, **meta, "enabled": True}


class ExtToggleRequest(BaseModel):
    enabled: bool


@router.post("/profiles/{name}/extensions/{ext_id}/toggle")
async def api_toggle_extension(name: str, ext_id: str, req: ExtToggleRequest):
    idx = _ext_load_index(name)
    if ext_id not in idx:
        raise HTTPException(404, "Không có extension này")
    idx[ext_id]["enabled"] = bool(req.enabled)
    _ext_save_index(name, idx)
    return {"status": "ok", "id": ext_id, "enabled": bool(req.enabled)}


@router.delete("/profiles/{name}/extensions/{ext_id}")
async def api_remove_extension(name: str, ext_id: str):
    import shutil
    idx = _ext_load_index(name)
    if ext_id in idx:
        del idx[ext_id]
        _ext_save_index(name, idx)
    d = os.path.join(_ext_dir(name), ext_id)
    if os.path.isdir(d):
        await run_in_threadpool(lambda: shutil.rmtree(d, ignore_errors=True))
    return {"status": "removed", "id": ext_id}


@router.delete("/profiles/{name}/cookies")
async def api_delete_cookies(name: str):
    """Delete cookies.json for a profile."""
    import os
    from .profile_manager import PROFILES_DIR
    cookie_path = os.path.join(PROFILES_DIR, name, "cookies.json")
    if os.path.exists(cookie_path):
        os.remove(cookie_path)
        return {"status": "deleted"}
    return {"status": "not_found"}


# profile -> when its launch started. A launch that never reports back must not
# lock the profile out for the rest of the process's life: before this was
# time-bounded, one crashed attempt meant "already running or opening" on every
# later click, and only a server restart cleared it.
_launching_profiles: Dict[str, float] = {}
_launching_lock = asyncio.Lock()
LAUNCH_GUARD_SEC = 90


def _pid_alive(pid) -> bool:
    """Is this PID still around? Unknown counts as alive, so a probe failure
    never lets two launchers run against the same profile directory."""
    try:
        import psutil

        return psutil.pid_exists(int(pid))
    except ImportError:
        pass
    except Exception:
        return True
    try:
        os.kill(int(pid), 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except Exception:
        return True


def _is_launching(profile_name: str) -> bool:
    import time

    started = _launching_profiles.get(profile_name)
    if started is None:
        return False
    if time.time() - started > LAUNCH_GUARD_SEC:
        _launching_profiles.pop(profile_name, None)   # stale — let it retry
        return False
    return True


# Phiên live view (preview) giữ hồ sơ quá lâu = bỏ hoang (18/11/2026 — contabo: lượt hẹn giờ của «Deep Biblical Echoes»
# bị «all candidate profiles are in use» 3 ngày liền dù /browser/status không còn phiên nào của hồ sơ). Không phiên
# xem nào của người dùng kéo dài quá chừng này; live view mà content_video giữ lại sau một lần đăng hỏng thì tới đây
# là đủ cho chủ xem nó dừng ở đâu.
PREVIEW_STALE_SEC = 6 * 3600


def _fmt_age(sec) -> str:
    try:
        sec = int(sec)
    except (TypeError, ValueError):
        return "?"
    if sec >= 86400:
        return f"{sec // 86400} d {sec % 86400 // 3600} h"
    if sec >= 3600:
        return f"{sec // 3600} h {sec % 3600 // 60} min"
    return f"{max(0, sec) // 60} min"


def _drop_preview(session_id: str, info: dict) -> None:
    """Đóng một phiên preview (tiến trình preview_server) và gỡ nó khỏi sổ. Không bao giờ ném."""
    proc = info.get("proc")
    if proc is not None and proc.poll() is None:
        try:
            import platform
            import subprocess
            if platform.system() == "Windows":
                subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, timeout=5)
            else:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except Exception:
                    proc.kill()
        except Exception:
            pass
    _preview_processes.pop(session_id, None)


def preview_holder(profile_name: str, reap: bool = True, now: float = None) -> Optional[dict]:
    """Phiên PREVIEW đang THẬT SỰ giữ hồ sơ này, hay None: {session_id, opened_by, age_sec, pid, port, attach}.

    reap=True (vòng lịch): dọn khoá hỏng trước khi kết luận «bận» — phiên đã chết; phiên attach mà Chromium nó gắn
    vào đã thoát (cổng CDP không còn trả lời); phiên mở quá PREVIEW_STALE_SEC. Mỗi phiên bị dọn ghi vào
    `_reaped_previews` để lượt chạy kể lại (pop_reaped_previews)."""
    import time as _t
    now = _t.time() if now is None else now
    holder = None
    for sid, info in list(_preview_processes.items()):
        if info.get("profile") != profile_name:
            continue
        proc = info.get("proc")
        if proc is not None and proc.poll() is not None:
            if reap:
                _preview_processes.pop(sid, None)
            continue
        if not info.get("started_at"):
            info["started_at"] = now          # sổ cũ không ghi giờ mở: tính từ lần đầu thấy
        age = now - float(info.get("started_at") or now)
        why = ""
        if reap and info.get("attach") and info.get("cdp_port") and not _cdp_alive(info.get("cdp_port")):
            why = "the browser it was attached to has exited"
        elif reap and age > PREVIEW_STALE_SEC:
            why = f"open for {_fmt_age(age)} (longer than {_fmt_age(PREVIEW_STALE_SEC)})"
        desc = {"session_id": sid, "opened_by": str(info.get("opened_by") or "canvas"), "age_sec": int(age),
                "pid": getattr(proc, "pid", None), "port": info.get("port"), "attach": bool(info.get("attach"))}
        if why:
            _drop_preview(sid, info)
            _reaped_previews.append(dict(desc, profile=profile_name, reason=why))
            del _reaped_previews[:-20]
            continue
        holder = holder or desc
    return holder


_reaped_previews: list = []


def pop_reaped_previews(profile_name: str) -> list:
    """Các phiên preview vừa bị preview_holder dọn cho hồ sơ này (rồi xoá khỏi danh sách)."""
    got = [r for r in _reaped_previews if r.get("profile") == profile_name]
    _reaped_previews[:] = [r for r in _reaped_previews if r.get("profile") != profile_name]
    return got


def describe_holder(h: Optional[dict]) -> str:
    """«live view preview_123 (opened by content_video, 2 h 5 min ago, pid 4321, port 43479)»."""
    if not h:
        return ""
    bits = [f"opened by {h.get('opened_by') or 'canvas'}", f"{_fmt_age(h.get('age_sec'))} ago"]
    if h.get("pid"):
        bits.append(f"pid {h['pid']}")
    if h.get("port"):
        bits.append(f"port {h['port']}")
    kind = "live view attached to an agent session" if h.get("attach") else "live view"
    return f"{kind} {h.get('session_id')} ({', '.join(bits)})"


def preview_holds_profile(profile_name: str) -> bool:
    """Hồ sơ này có đang bị MỘT PHIÊN PREVIEW (live view trên canvas) giữ không?

    Vòng lịch cần câu hỏi hẹp này — tách khỏi is_profile_running — vì cách xử
    hai kẻ giữ khác nhau: phiên process-manager của chính agent (lượt trước
    chạy quá giờ) thì dọn rồi chiếm; còn live view của NGƯỜI DÙNG thì tuyệt đối
    không giết — coi là bận và thử hồ sơ kế. Trước đây vòng lịch không nhìn
    thấy _preview_processes nên spawn thẳng vào khoá Chromium: lỗi
    "already open in another process (pid …)" nổ ở giây ~10, trượt cửa sổ dò
    1 giây, và lượt vào sổ Failed đỏ thay vì Bỏ qua xám."""
    for _sid, info in list(_preview_processes.items()):
        proc = info.get("proc")
        if proc is not None and proc.poll() is not None:
            continue   # phiên chết — để chỗ khác dọn, đây chỉ đọc
        if info.get("profile") == profile_name:
            return True
    return False


def is_profile_running(profile_name: str) -> bool:
    from .process_manager import browser_process_manager
    # Check normal running profiles. A recorded status of "running" is not
    # proof: if the launcher was killed the record survives, and the profile
    # would be unopenable until restart. Verify the process is really there.
    for inst in browser_process_manager.list_all():
        if inst.get("profile") == profile_name and inst.get("status") == "running":
            pid = inst.get("pid")
            if pid and not _pid_alive(pid):
                continue
            return True
            
    # Check preview running profiles
    dead_sessions = []
    is_running = False
    for session_id, info in list(_preview_processes.items()):
        proc = info.get("proc")
        if proc and proc.poll() is not None:
            dead_sessions.append(session_id)
        elif info.get("profile") == profile_name:
            is_running = True
            
    for session_id in dead_sessions:
        _preview_processes.pop(session_id, None)
        
    return is_running

def shardx_pin(version: str) -> Optional[str]:
    """Số phiên bản trong một chuỗi ghim ShardX, hay None nếu không phải ghim ShardX.

    Phải tách CHÍNH XÁC như browser_manager.js:1153
    (bỏ 'ShardX', bỏ tiếp dấu '-' và khoảng trắng đầu), vì UI ghi hai dạng:
    routes.py:622 phát ra "ShardX <ver>" (dấu cách) cho browser_version và
    "ShardX-<ver>" (gạch nối) cho bas_version. Lệch một ký tự là preflight đi tìm
    thư mục engine khác với thư mục launcher thật sự mở.
    """
    v = str(version or "")
    if "ShardX" not in v:
        return None
    return v.replace("ShardX", "", 1).lstrip().lstrip("-").strip()


# Mỗi mã là MỘT câu người dùng làm được việc với nó. Thứ tự ở check_launch_blockers
# đi từ "không đời nào chạy được" xuống "thiếu giấy phép".
LAUNCH_BLOCKER_MESSAGES = {
    "ENGINE_WINDOWS_ONLY": (
        "This profile is pinned to a BAS (Security Browser) engine, and BAS ships "
        "Windows binaries only — it cannot run on this system at all. There is no "
        "ShardX engine installed here to run it on instead, so nothing can open "
        "this profile yet. Download a ShardX engine from the Browser page (Engine "
        "versions) — ShardX has a native build for this platform and needs no key "
        "— and this profile will run on it."
    ),
    "SHARDX_ENGINE_MISSING": (
        "This profile is pinned to a ShardX engine that is not downloaded on this "
        "machine. Install it from the Browser page (Engine versions), then launch "
        "again."
    ),
    "BAS_KEY_REQUIRED": (
        "This profile uses a BAS engine, which needs a BAS Fingerprint "
        "API key. Enter one in Settings, or create the profile with a "
        "ShardX engine instead — ShardX is free and needs no key."
    ),
    "BAS_KEY_EXPIRED": (
        "This profile's BAS engine has a fingerprint key that was REJECTED the "
        "last time a browser actually tried to open (expired or invalid). Enter a "
        "valid BAS key in Settings, or repin this profile to a ShardX engine — "
        "ShardX needs no key. A single successful BAS launch clears this by itself."
    ),
    "PROXY_SOCKS5_AUTH_UNSUPPORTED": (
        "This profile uses a SOCKS5 proxy with a username and password, and the "
        "ShardX engine cannot authenticate to one: Chromium has no SOCKS5 login "
        "support, so the credentials are dropped and every page fails with "
        "ERR_PROXY_CONNECTION_FAILED. Use an HTTP/HTTPS proxy from the same "
        "provider (same credentials usually work), or point this profile at an "
        "unauthenticated SOCKS5 endpoint."
    ),
    "PROXY_FORMAT_UNSUPPORTED": (
        "This profile's proxy is not in a form any engine can read. Use "
        "scheme://user:password@host:port (or scheme://host:port with no login) "
        "and one of http, https, socks5, socks4. The provider style "
        "scheme://host:port:user:password is NOT understood — rewrite it with the "
        "'@' form. Left as is, ShardX starts and every page fails with "
        "ERR_NO_SUPPORTED_PROXIES."
    ),
}


# Dạng proxy nào thật sự tồn tại trong hồ sơ, đo trên 102 thư mục
# data/extensions_data/browser/browser_profiles: 76 có config.json, 14 có proxy —
# 9 dạng "socks5://user:pass@host:port", 3 dạng nhà cung cấp
# "socks5://host:port:user:pass" (một cái còn gõ nhầm scheme "sock5s"),
# 1 http có mật khẩu, 1 socks5 trần. Tức 12/14 là SOCKS5 CÓ MẬT KHẨU.
_PROXY_SCHEMES = ("http", "https", "socks5", "socks4")

# scheme://user:pass@host:port — dạng chuẩn, dạng duy nhất normalizeProxy() để yên
# mà vẫn đúng.
_RE_PROXY_AT = re.compile(
    r"^(?P<scheme>[a-z0-9]+)://(?P<user>[^:/@]+):(?P<password>[^:/@]*)@"
    r"(?P<host>[^:/@]+):(?P<port>\d+)/?$", re.I)
# scheme://host:port — không đăng nhập.
_RE_PROXY_BARE = re.compile(
    r"^(?P<scheme>[a-z0-9]+)://(?P<host>[^:/@]+):(?P<port>\d+)/?$", re.I)
# scheme://host:port:user:pass — dạng nhà cung cấp Việt Nam hay phát.
_RE_PROXY_COLON = re.compile(
    r"^(?P<scheme>[a-z0-9]+)://(?P<host>[^:/@]+):(?P<port>\d+):"
    r"(?P<user>[^:/@]+):(?P<password>[^:/@]+)/?$", re.I)


def parse_proxy(raw: str) -> Optional[dict]:
    r"""Đọc chuỗi proxy thành các phần, hoặc None khi không đọc nổi.

    CỐ Ý không dùng lại browser_manager.normalizeProxy(): hàm đó đọc SAI thứ tự.
    Regex của nó (browser_manager.js:1790) bắt bốn nhóm rồi gán
    [user, pass, host, port], trong khi chuỗi nhà cung cấp thật sự là
    [host, port, user, pass]. Nó không gây hại chỉ vì nhóm cuối bị ép phải là
    chữ số, nên "…:24146:sObgXjw1:rC5CCCO5mIMz" không khớp và đi qua nguyên vẹn —
    một lỗi được che bởi một lỗi khác. Sửa mỗi phần \d+ mà không đảo thứ tự sẽ
    biến host thành user và đẩy hồ sơ ra một proxy không tồn tại.
    """
    v = str(raw or "").strip()
    if not v:
        return None
    for form, rx in (("creds_at", _RE_PROXY_AT),
                     ("bare", _RE_PROXY_BARE),
                     ("colon", _RE_PROXY_COLON)):
        m = rx.match(v)
        if not m:
            continue
        g = m.groupdict()
        scheme = g["scheme"].lower()
        return {
            "form": form,
            "scheme": scheme,
            "scheme_known": scheme in _PROXY_SCHEMES,
            "host": g["host"],
            "port": int(g["port"]),
            "user": g.get("user") or "",
            "password": g.get("password") or "",
            "has_credentials": bool(g.get("user")),
        }
    return None


def proxy_blocker(version: str, raw_proxy: str) -> Optional[str]:
    """Proxy này có chạy được trên nhân đã ghim không — chỉ xét nhánh ShardX.

    Đo thật bằng chính engine đã cài (149.0.7827.103, chrome.exe --headless
    --dump-dom https://api.ipify.org):

      • socks5://host:port:user:pass  → ERR_NO_SUPPORTED_PROXIES
      • sock5s://…  (gõ nhầm scheme)  → ERR_NO_SUPPORTED_PROXIES
      • socks5://host:port  (đã rụng mật khẩu, proxy đòi đăng nhập)
                                      → ERR_PROXY_CONNECTION_FAILED
      • http://host:port    (đã rụng mật khẩu, proxy đòi đăng nhập)
                                      → ERR_PROXY_CONNECTION_FAILED
      • không proxy                   → mở được, trả IP thật

    Tin TỐT: KHÔNG có rò IP. Chromium từ chối hẳn chứ không âm thầm đi thẳng, nên
    nỗi lo "chạy trần mà tưởng có proxy" là không đúng với nhân này. Tin xấu: cả
    bốn ca hỏng đều mở trình duyệt thành công rồi mọi trang mới lỗi — nên lượt chạy
    vẫn vào sổ là "running" và báo cáo vẫn nói thành công.

    Vì sao chỉ chặn nhánh ShardX: đây là những gì ĐO ĐƯỢC. Nhánh BAS đưa nguyên
    chuỗi cho plugin native (browser-with-fingerprints không hề kiểm định dạng —
    src/plugin/utils.js:51 chỉ xem có phải string không), và BAS tự cắm proxy chứ
    không qua --proxy-server, nên nó CÓ THỂ đăng nhập SOCKS5. Không kiểm chứng
    được trên máy này vì khoá BAS đã hết hạn, và đoán bừa rồi chặn nhầm thì tệ hơn
    là để launcher tự nói.

    Vì sao http/https CÓ mật khẩu KHÔNG bị chặn ở đây: nó sửa được thật, bằng cách
    chuyển sang tuỳ chọn `proxy` của Playwright (xem bản vá gửi Builder B). Chặn
    một thứ sắp chạy được chỉ tổ phải gỡ ra ngay sau đó.
    """
    if not shardx_pin(version):
        return None
    info = parse_proxy(raw_proxy)
    if raw_proxy and not info:
        return "PROXY_FORMAT_UNSUPPORTED"
    if not info:
        return None
    if not info["scheme_known"] or info["form"] == "colon":
        return "PROXY_FORMAT_UNSUPPORTED"
    if info["has_credentials"] and info["scheme"].startswith("socks"):
        # Chromium không biết đăng nhập SOCKS5, và Playwright chặn thẳng ở
        # node_modules/playwright-core/lib/server/browserContext.js:665
        # ("Browser does not support socks5 proxy authentication"). Không có
        # đường nào qua nếu không dựng một relay cục bộ.
        return "PROXY_SOCKS5_AUTH_UNSUPPORTED"
    return None


def check_launch_blockers(profile_name: str) -> Optional[str]:
    """Why this profile cannot start, in words the user can act on.

    Ba lý do, chỉ dùng thông tin có sẵn trên đĩa (không gọi mạng — hàm này nằm
    trên đường mở trình duyệt và trên preview_preflight):

    1. ENGINE_WINDOWS_ONLY — hồ sơ ghim nhân BAS trên máy không chạy được BAS
       VÀ máy đó cũng không có engine ShardX nào để mượn. BAS là nhị phân PE;
       ngoài Windows không có cách nào chạy. Hỏi khoá vân tay ở đây là hỏi sai
       câu: có khoá cũng vẫn không chạy. Nếu CÓ ShardX đã cài thì hàm này KHÔNG
       từ chối — launcher mượn nhân ShardX và in ENGINE_SUBSTITUTED (xem chỗ gọi
       supports_bas() bên dưới).

    2. SHARDX_ENGINE_MISSING — ghim ShardX nhưng engine chưa tải. Không chặn thì
       browser_manager.js:1200 ném lỗi BÊN TRONG try mà catch duy nhất (:1310)
       chỉ console.warn, nên shardxExePath vẫn null, guard :1321 trượt, và hồ sơ
       tụt âm thầm sang nhánh BAS — người dùng nhận "BAS engine, Windows only"
       trong khi sự thật là "engine ShardX chưa tải".

    3. BAS_KEY_REQUIRED — hồ sơ BAS trên Windows, không vân tay cục bộ, không
       khoá. Cuộc gọi API vân tay trả "Query limit reached" và launcher chết sau
       chừng mười giây, màn hình trống, lý do chỉ nằm trong log.

    Ngoại lệ has_local_fp ở nhánh 3 CỐ Ý giữ nguyên: _get_bas_key() chỉ đọc
    data/global_settings.json, còn browser_manager.fetchServiceKey() (:531) khi
    file đó trống thì còn hỏi khoá dùng chung ở api.tubecreate.com. Python không
    thấy khoá đó, nên siết nhánh này sẽ chặn nhầm những máy đang chạy được bằng
    khoá chung. Khoá chung HẾT HẠN chỉ lộ ra lúc launch, và đó là chuyện của
    run_log/log_tail, không phải của preflight.
    """
    from .profile_manager import PROFILES_DIR, get_profile
    from . import shardx_runtime as sx

    config = get_profile(profile_name) or {}
    # Hồ sơ của trình duyệt ngoài (ixBrowser…) không chạy nhân nào của ta: không
    # có gì để chặn ở đây. Kiểm API cục bộ của nó nằm ở launch_refusal (có gọi mạng).
    if _external.external_of(config):
        return None
    version = str(config.get("browser_version") or "")

    shardx_ver = shardx_pin(version)
    if shardx_ver:
        try:
            if not sx.is_installed(shardx_ver):
                return "SHARDX_ENGINE_MISSING"
        except Exception:
            pass          # không chắc thì cho qua; launcher sẽ nói lý do thật
        # Engine có rồi thì tới lượt proxy: ShardX mở được với proxy hỏng, và
        # mở được là đủ để lượt chạy vào sổ "running" dù không trang nào tải nổi.
        return proxy_blocker(version, config.get("proxy") or "")

    # Không có "ShardX" trong chuỗi = ghim BAS, kể cả "" / "default" / số trần.
    #
    # Host không chạy được BAS thì CHƯA chắc là từ chối. browser_manager.js có sẵn
    # nhánh mượn nhân: ghim BAS mà họ BAS không dùng được ở đây, nhưng máy CÓ engine
    # ShardX, thì nó mở bằng ShardX và in ENGINE_SUBSTITUTED. Preflight chạy TRƯỚC,
    # nên nếu ở đây cứ chặn thẳng thì nhánh kia thành mã chết và 63 hồ sơ ghim BAS
    # cũ trên một VPS Linux có ShardX bị từ chối dù mở được. Hai tầng phải nói cùng
    # một câu: chỉ từ chối khi KHÔNG có nhân nào mở nổi hồ sơ này.
    try:
        host_runs_bas = sx.supports_bas()
    except Exception:
        host_runs_bas = True      # không chắc thì cho qua; launcher sẽ nói lý do thật
    if not host_runs_bas:
        try:
            borrowed = (sx.installed_versions() or [None])[0]
        except Exception:
            borrowed = None
        if not borrowed:
            return "ENGINE_WINDOWS_ONLY"
        # Sẽ chạy bằng ShardX, nên phải xét proxy theo luật của ShardX — đúng nhân
        # mà nó thật sự dùng, không phải nhân được ghim trên giấy.
        return proxy_blocker(sx.shardx_pin(borrowed), config.get("proxy") or "")

    profile_dir = os.path.join(PROFILES_DIR, profile_name)
    has_local_fp = any(
        os.path.isfile(os.path.join(profile_dir, n))
        for n in ("fingerprint_saved.json", "fingerprint.json", "shardx_fingerprint.json")
    )
    # Bằng chứng thắng suy đoán. Ngoại lệ has_local_fp bên dưới vẫn giữ (lý do ở
    # docstring: _get_bas_key() mù với khoá dùng chung), nhưng nó KHÔNG được phép
    # thắng một lượt mở thật đã chết vì khoá. Đo trên máy này: cả ba hồ sơ chạy
    # theo lịch hôm nay (truyenhangdoc, chanquasdi, basmoi) đều CÓ
    # fingerprint_saved.json, đều lọt preflight nhờ đúng ngoại lệ đó, và đều chết
    # 23/23 lượt vì khoá BAS. Vân tay cục bộ tránh được cuộc gọi LẤY vân tay mới,
    # nhưng engine vẫn kiểm khoá lúc mở — nên "có vân tay" chưa bao giờ là lý do
    # để tin rằng khoá còn sống.
    #
    # Chỉ chặn khi verdict == "bad", tức một lượt mở THẬT đã hỏng vì khoá trong
    # BAS_KEY_BAD_TTL gần đây, và đúng key_id đang dùng. Không suy ra từ việc
    # "không thấy khoá trong global_settings.json" — đó mới là phép siết đã bị
    # cảnh báo, vì browser_manager.fetchServiceKey() (:740) còn tải khoá dùng
    # chung ở api.tubecreate.com mà Python không nhìn thấy.
    try:
        if (sx.bas_key_state() or {}).get("verdict") == "bad":
            return "BAS_KEY_EXPIRED"
    except Exception:
        pass

    if has_local_fp or _get_bas_key():
        return None
    return "BAS_KEY_REQUIRED"


# Câu chữ engine BAS ném ra khi khoá vân tay không dùng được. Lấy từ chính các
# nhánh browser_manager.js:1597 đang bắt, cộng ca "key is missing" mà chưa test nào
# phủ.
_BAS_KEY_ERROR_MARKERS = (
    "key expired",
    "invalid key",
    "fingerprintswitcher key is missing",
    "query limit reached",
)


def note_launch_output(text: str) -> Optional[str]:
    """Đọc log một lượt mở và ghi lại phán quyết về khoá BAS nếu thấy.

    shardx_runtime.mark_bas_key_bad() là thứ DUY NHẤT biến bas_key_state() từ
    "unknown" thành "bad", và cho tới giờ KHÔNG AI gọi nó — nên kiểm kê mãi mãi nói
    "chưa biết" dù máy này đã hỏng 23/23 lượt. Đây là một chỗ gọi, không phải chỗ
    tốt nhất: /log/{profile} chỉ chạy khi có người mở log. Chỗ đúng là monitor nền
    trong process_manager.py, nơi luôn thấy tiến trình chết và đọc được log — nằm
    ngoài phạm vi lần sửa này (xem tóm tắt).

    Trả về mã đã ghi, hay None khi log không nói gì về khoá.
    """
    low = str(text or "").lower()
    if not low:
        return None
    try:
        from . import shardx_runtime as sx
        if any(m in low for m in _BAS_KEY_ERROR_MARKERS):
            # Cắt lấy đúng dòng chứa lỗi để reason đọc được, thay vì 5KB log.
            reason = next((ln.strip() for ln in str(text).splitlines()
                           if any(m in ln.lower() for m in _BAS_KEY_ERROR_MARKERS)), "")
            sx.mark_bas_key_bad(reason)
            return "bad"
    except Exception:
        pass
    return None


def _refresh_kho_proxy(profile_name) -> None:
    """Hồ sơ gắn kho proxy: lấy / đổi proxy từ kho TRƯỚC khi mở (26/10/2026).

    Gọi ở launch_refusal (trước khi xét proxy_blocker — xét trên proxy SẼ dùng, không phải proxy cũ),
    process_manager.spawn và _spawn_preview_server. Lặp lại an toàn; không bao giờ chặn việc mở.
    """
    try:
        from . import proxy_pool as pool
        r = pool.refresh_profile_proxy(str(profile_name))
        if r.get("changed"):
            print(f"[proxy-kho] {profile_name}: {r.get('reason')} → proxy mới từ kho '{r.get('kho')}'")
    except Exception as e:  # noqa: BLE001 — kho hỏng thì mở bằng proxy đang có
        print(f"[proxy-kho] {profile_name}: không làm mới được proxy từ kho: {e}")


def _close_external_if_ours(profile_name: str) -> bool:
    """Đóng hồ sơ trình duyệt ngoài nếu TubeCLI mở nó (external_session.json)."""
    try:
        from .profile_manager import PROFILES_DIR
        d = os.path.join(PROFILES_DIR, str(profile_name))
        if not os.path.isdir(d):
            return False
        return _external.close_if_ours(d)
    except Exception as e:
        print(f"[browser] close external profile {profile_name} failed: {e}")
        return False


def _close_local_first(profile_name: str) -> bool:
    """Trình duyệt GỐC: đóng êm (CDP Browser.close) TRƯỚC khi giết cây tiến trình preview — Chrome là con của node preview,
    taskkill /T /F cuốn luôn nó → ghi «thoát không sạch» (bong bóng «Restore pages?»), cookie/phiên vừa ghi có thể mất.
    Hồ sơ khác (ShardX/BAS/ixBrowser) giữ nguyên thứ tự cũ."""
    try:
        from .profile_manager import get_profile
        ext = _external.external_of(get_profile(profile_name) or {})
    except Exception:
        return False
    if not ext or ext.get("kind") != "local":
        return False
    return _close_external_if_ours(profile_name)


def _local_proxy_refusal(profile_name: str, ext: dict) -> Optional[dict]:
    """Trình duyệt gốc: proxy có mật khẩu → không mở (mở là chạy bằng IP thật). Kho đổi proxy trước khi xét."""
    _refresh_kho_proxy(profile_name)
    from . import local_browsers as LB
    from .profile_manager import get_profile
    why = LB.proxy_problem((get_profile(profile_name) or {}).get("proxy"))
    if not why:
        return None
    return {"code": "LOCAL_PROXY_UNSUPPORTED", "profile": str(profile_name),
            "provider": ext.get("provider"), "message": why}


def launch_refusal(profile_name: str) -> Optional[dict]:
    """Cùng một lời từ chối cho MỌI đường mở: /launch, live view, và lịch chạy.

    Trước đây chỉ /launch biết diễn giải mã chặn, nên lượt theo lịch cứ spawn rồi
    ghi "running" cho một tiến trình chết sau một giây.
    """
    # Trình duyệt ngoài: hỏi API cục bộ (127.0.0.1, vài trăm ms) để nói ngay
    # "ixBrowser chưa mở / chưa bật Local API" thay vì để tiến trình spawn rồi chết.
    try:
        from .profile_manager import get_profile
        ext = _external.external_of(get_profile(profile_name) or {})
    except Exception:
        ext = None
    if ext:
        why = _external.probe(ext, timeout=1.5)
        if not why and ext.get("kind") == "local":
            refusal = _local_proxy_refusal(profile_name, ext)
            if refusal:
                return refusal
        if not why:
            return None
        return {
            "code": "EXTERNAL_UNREACHABLE",
            "profile": str(profile_name),
            "provider": ext.get("provider"),
            "message": why,
        }
    _refresh_kho_proxy(profile_name)
    code = check_launch_blockers(profile_name)
    if not code:
        return None
    return {
        "code": code,
        "profile": str(profile_name),
        "message": LAUNCH_BLOCKER_MESSAGES.get(
            code, f"This profile cannot launch on this system ({code})."),
    }


@router.post("/launch")
async def api_launch_browser(req: LaunchRequest):
    refusal = launch_refusal(req.profile)
    if refusal:
        raise HTTPException(400, refusal)

    async with _launching_lock:
        if _is_launching(req.profile) or is_profile_running(req.profile):
            raise HTTPException(400, f"Profile '{req.profile}' is already running or opening.")
        import time as _time

        _launching_profiles[req.profile] = _time.time()
        
    try:
        from .process_manager import browser_process_manager
        result = browser_process_manager.spawn(
            profile=req.profile, prompt=req.prompt, url=req.url, headless=req.headless, manual=req.manual, ai_model=req.ai_model, context=req.context
        )
        return result
    finally:
        async with _launching_lock:
            _launching_profiles.pop(req.profile, None)

def port_is_isolated(port: int) -> bool:
    """Cổng này là preview CÔ LẬP MẠNG (mở bằng --isolate cho người lạ) còn sống?"""
    for info in list(_preview_processes.values()):
        if info.get("port") == int(port) and info.get("isolated"):
            proc = info.get("proc")
            return proc is None or proc.poll() is None
    return False


async def launch_public_preview(profile: str) -> dict:
    """Mở preview CÔ LẬP MẠNG cho phiên người lạ (skill browser.remote, core/public_browser).

    Khác /preview/launch: KHÔNG giành hồ sơ đang bận (agent đang chạy, chủ đang mở trên
    canvas) — người lạ không được đá việc của chủ; luôn --isolate (net_guard, không tải về,
    phiên sạch); nhân BAS thì preview_server từ chối (ISOLATE_UNSUPPORTED) → báo lỗi.
    Trả {ok, port, session_id} hoặc {ok: False, reason, message}."""
    from .profile_manager import PROFILES_DIR as _PD
    if not profile or not os.path.isdir(os.path.join(_PD, str(profile))):
        return {"ok": False, "reason": "no_profile", "message": "profile not found"}
    async with _launching_lock:
        if _is_launching(profile) or is_profile_running(profile):
            return {"ok": False, "reason": "in_use", "message": "profile is busy"}
        from .process_manager import browser_process_manager as _bpm
        try:
            with _bpm._instances_lock:
                _snap = list(_bpm._instances.values())
        except Exception:
            _snap = []
        _pf = preview_preflight(profile, _preview_processes, _snap,
                                in_flight_others=sum(1 for x in _launching_profiles if x != profile))
        if _pf is not None:
            return {"ok": False, "reason": str(_pf.get("reason") or "preflight"),
                    "message": str(_pf.get("message_vi") or "")[:300]}
        _launching_profiles[profile] = time.time()
    try:
        proc, port, early_output = await _spawn_preview_server(profile, "", extra_args=("--isolate",))
        session_id = f"public_{int(time.time() * 1000)}"
        _preview_processes[session_id] = {
            "proc": proc, "port": port, "profile": profile, "started_at": time.time(),
            "opened_by": "public", "early_output": early_output, "isolated": True,
        }
        return {"ok": True, "port": port, "session_id": session_id}
    except HTTPException as e:
        return {"ok": False, "reason": "launch_failed", "message": str(e.detail)[:300]}
    finally:
        async with _launching_lock:
            _launching_profiles.pop(profile, None)


def public_browser_capacity(names) -> dict:
    """Hồ sơ nào đang bận + RAM còn mở nổi mấy phiên — KHÔNG mở gì cả, chỉ đo.

    Cho action «info» của skill browser.remote: Town phải khoá nút «Thuê» TRƯỚC khi khách
    bấm, chứ không để họ trả tiền rồi nhận lỗi (user 4/10/2026: «server quá tải thì không
    cho thuê thêm»). Cùng công thức với _low_memory_reason mà launch_public_preview đang áp,
    nên con số ở đây khớp với cái cổng thật sẽ quyết định.
    """
    out = []
    for n in names:
        try:
            busy = bool(_is_launching(str(n)) or is_profile_running(str(n)))
        except Exception:      # noqa: BLE001 — đo được tới đâu báo tới đó
            busy = False
        out.append({"name": str(n), "busy": busy})
    avail = per = None
    try:
        avail = _available_ram_mb()
        per = _preview_session_mb()
    except Exception:      # noqa: BLE001
        pass
    # avail = RAM CÒN TRỐNG (phiên đang chạy đã trừ rồi) ⇒ đây là số phiên mở THÊM được.
    ram_slots = None
    if avail is not None and per:
        ram_slots = max(0, int(avail) // int(per))
    can_create = False
    try:
        from . import shardx_runtime as _sx
        can_create = bool(_sx.installed_versions())
    except Exception:      # noqa: BLE001 — chưa có nhân thì không tạo được hồ sơ mới
        can_create = False
    return {"profiles": out, "ram_free_mb": None if avail is None else int(avail),
            "session_mb": None if per is None else int(per), "ram_slots": ram_slots,
            "can_create": can_create}


def stop_public_preview(profile: str, port: int) -> None:
    """Tắt preview cô lập của phiên người lạ + dọn file họ đã tải lên (temp_uploads/pub<port>_*)."""
    import shutil
    for sid, info in list(_preview_processes.items()):
        if info.get("profile") == profile and info.get("isolated"):
            stop_preview_for_profile(profile)
            break
    try:
        base = _upload_temp_dir()
        for name in os.listdir(base):
            if name.startswith(public_upload_prefix(port)):
                shutil.rmtree(os.path.join(base, name), ignore_errors=True)
    except Exception:
        pass


def stop_preview_for_profile(profile: str) -> bool:
    """Dừng (các) phiên PREVIEW đang giữ một hồ sơ — tách khỏi route /stop để
    vòng lịch gọi được khi người dùng bấm Run tay: ý định tường minh thì nhường
    chỗ, dừng live view của chính chủ rồi agent chạy; khung trên canvas tự
    chuyển sang xem phiên agent qua attach offer."""
    stopped = False
    for session_id, info in list(_preview_processes.items()):
        if info.get("profile") == profile:
            proc = info.get("proc")
            if proc:
                try:
                    import platform
                    import subprocess
                    if platform.system() == "Windows":
                        subprocess.run(
                            ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                            capture_output=True, timeout=5
                        )
                    else:
                        proc.terminate()
                except Exception:
                    pass
            _preview_processes.pop(session_id, None)
            stopped = True
    return stopped


@router.post("/stop")
async def api_stop_browser(req: StopRequest):
    from .process_manager import browser_process_manager, force_kill_profile
    stopped = False

    # 0. Trình duyệt gốc: đóng êm trước, kẻo bước 2 (taskkill /T /F node preview) giết cưỡng bức nó.
    if await asyncio.to_thread(_close_local_first, req.profile):
        stopped = True

    # 1. Stop normal browser process
    if browser_process_manager.stop_by_profile(req.profile):
        stopped = True

    # 2. Stop preview browser process
    if stop_preview_for_profile(req.profile):
        stopped = True

    # 3. Trình duyệt ngoài (ixBrowser…): giết node không đóng được cửa sổ của phần
    #    mềm kia — đóng qua API của nó, CHỈ khi TubeCLI là bên đã mở.
    if await asyncio.to_thread(_close_external_if_ours, req.profile):
        stopped = True
            
    # Dọn phần hệ điều hành còn giữ: chrome mồ côi từ phiên trước, node preview
    # server không còn trong dict, và khoá Singleton chrome để lại khi bị giết cứng.
    report = {}
    if req.force:
        report = await asyncio.to_thread(force_kill_profile, req.profile)
        if report.get("killed") or report.get("locks_removed"):
            stopped = True

    # "Không có gì để dừng" là kết quả hợp lệ của lệnh dọn, không phải lỗi 404 —
    # trước đây client phải nuốt lỗi rồi mở tiếp vào một profile vẫn đang bị khoá.
    return {
        "status": "stopped" if stopped else "idle",
        "profile": req.profile,
        "killed": report.get("killed", []),
        "locks_removed": report.get("locks_removed", []),
        "errors": report.get("errors", []),
    }

@router.get("/status")
async def api_browser_status(request: Request):
    from .process_manager import browser_process_manager
    # list_running (KHÔNG list_all): nó refresh trạng thái thoát rồi lọc đúng
    # status=="running", nên hồ sơ đã đóng (instance completed/error còn nằm trong
    # registry vì không prune) thôi bị báo "đang mở" cho frontend. Các consumer
    # khác vẫn dùng list_all riêng — chỉ /status đổi.
    instances = browser_process_manager.list_running()
    
    # Add preview processes to the instances list so the frontend knows they are running
    dead_sessions = []
    for session_id, info in list(_preview_processes.items()):
        proc = info.get("proc")
        if proc and proc.poll() is not None:
            dead_sessions.append(session_id)
        else:
            exists = False
            for inst in instances:
                if inst.get("profile") == info.get("profile") and inst.get("status") == "running":
                    exists = True
                    break
            if not exists:
                instances.append({
                    "instance_id": session_id,
                    "profile": info.get("profile"),
                    "status": "running",
                    "manual": True,
                    "is_preview": True,
                    # Cổng của phiên preview: khung Browser trên canvas cần nó để TỰ
                    # nối vào phiên do agent mở. Không có, khung đứng im ở nút "Mở
                    # live view" trong khi browser đã chạy — người dùng thấy agent
                    # bảo "đã mở" mà màn hình trống.
                    "port": info.get("port")
                })
                
    for session_id in dead_sessions:
        _preview_processes.pop(session_id, None)

    # SHAREE chỉ thấy phiên của hồ sơ TRONG scope, và chỉ phần khung xem-chung
    # cần (nối cổng preview) — không pid, không log_file, không prompt: hoạt
    # động của các hồ sơ ngoài nhóm không phải việc của khách.
    gscope = getattr(request.state, "guest_scope", None)
    if gscope is not None:
        allowed = set(str(x) for x in (gscope.get("profiles") or []))
        instances = [{
            "instance_id": i.get("instance_id"),
            "profile": i.get("profile"),
            "status": i.get("status"),
            "manual": i.get("manual"),
            "is_preview": i.get("is_preview"),
            "port": i.get("port"),
        } for i in instances
            if isinstance(i, dict) and str(i.get("profile") or "") in allowed]

    return {"instances": instances}

@router.get("/log/{profile}")
async def api_browser_log(profile: str):
    """Read latest log file for a browser profile instance."""
    from .process_manager import browser_process_manager
    # Find latest instance for this profile
    all_instances = browser_process_manager.list_all()
    instance = None
    for inst in reversed(all_instances):
        if inst.get("profile") == profile:
            instance = inst
            break
    
    if not instance:
        return {"error": "No instance found for this profile", "log": ""}
    
    log_file = instance.get("log_file", "")
    log_content = ""
    if log_file and os.path.exists(log_file):
        try:
            with open(log_file, "r", encoding="utf-8") as f:
                log_content = f.read(5000)  # Last 5KB
        except Exception as e:
            log_content = f"Error reading log: {e}"
    else:
        log_content = f"Log file not found: {log_file}"
    
    # Log đã đọc rồi thì đọc nốt xem nó có nói khoá BAS hỏng không — rẻ, và là
    # cách duy nhất hiện có để kiểm kê biết khoá đã chết.
    #
    # CHỈ đọc log còn MỚI. Route này chạy mỗi lần có người bấm xem log, và nó lấy
    # instance gần nhất của hồ sơ — không chặn thì một file log từ tuần trước cứ
    # mỗi lần mở lại đóng dấu "khoá hỏng" một lần nữa, gia hạn lệnh chặn vô hạn
    # dù khoá đã được thay. Quá BAS_KEY_BAD_TTL thì log đó hết là bằng chứng.
    try:
        import time as _t
        from . import shardx_runtime as _sx
        if log_file and os.path.exists(log_file):
            if (_t.time() - os.path.getmtime(log_file)) < _sx.BAS_KEY_BAD_TTL:
                note_launch_output(log_content)
    except Exception:
        pass

    return {
        "instance_id": instance.get("instance_id"),
        "status": instance.get("status"),
        "command": instance.get("command"),
        "log_file": log_file,
        "log": log_content,
        "debug": instance.get("debug", {}),
    }

def _get_bas_key() -> str:
    """The BAS fingerprint licence key, or "" when the user has none.

    ShardX needs nothing; BAS fetches its fingerprints from an API that meters
    by key, so a BAS profile without one cannot launch at all.
    """
    import json as _json

    try:
        from tubecli.config import DATA_DIR

        path = os.path.join(str(DATA_DIR), "global_settings.json")
        if not os.path.exists(path):
            return ""
        with open(path, "r", encoding="utf-8") as f:
            settings = _json.load(f)
        key = (settings.get("bas_fingerprint_key")
               or (settings.get("browser_service_keys") or {}).get("bas") or "")
        return str(key).strip()
    except Exception:
        return ""


def _ix_create_supported() -> bool:
    """File này còn đi theo hot-patch tới máy lõi CŨ: ở đó account_login chưa có create_ix_profile
    (lõi 2026.08.09.265) / keychain chưa có app_caller → không mời tạo hồ sơ ixBrowser (bấm là 500)."""
    try:
        from tubecli.core import account_login as AL
        from tubecli.extensions.keychain import channels as CH
        return hasattr(AL, "create_ix_profile") and hasattr(CH, "app_caller")
    except Exception:
        return False


def _local_browsers_safe() -> list:
    try:
        from . import local_browsers as LB
        return LB.detect()
    except Exception as e:      # noqa: BLE001 — dò hỏng không được làm hỏng cả danh sách nhân
        print(f"[browser] local browser detection failed: {e}")
        return []


@router.get("/engine/versions")
async def api_get_engine_versions(request: Request = None):
    # Extension ixBrowser đã cài (route của nó có mặt) → form «+ Profile» hiện lựa chọn ixBrowser. CLI gọi thẳng (không request).
    ix_installed = (bool(request) and _ix_create_supported()
                    and any(getattr(r, "path", "") == "/api/v1/ixbrowser/status" for r in request.app.routes))

    def _fetch():
        import json
        import os
        
        try:
            ext_dir = os.path.dirname(__file__)
            versions = []
            api_error = None
            
            # 1. Fetch versions from private API server (fast, no HEAD requests)
            private_api_url = "https://api.tubecreate.com/api/fingerprints/check_versions.php"
            try:
                from tubecli.core import urllib3_guard
                urllib3_guard.heal()              # yt-dlp nạp lại nhiều lần làm requests hỏng — gộp trước khi gọi
            except Exception:      # noqa: BLE001 — lõi cũ chưa có module này (file đi qua hot-patch)
                pass
            try:
                import requests
                from tubecli.config import get_language
                lang = get_language()
                resp = requests.post(private_api_url, json={"lang": lang}, timeout=15)
                if resp.status_code == 200:
                    private_data = resp.json()
                    if private_data.get("success"):
                        for pv in private_data.get("versions", []):
                            pv_name = pv.get("browser_version")
                            if not pv_name or pv_name == "Unknown":
                                pv_name = pv.get("bas_version")
                            if not pv_name:
                                pv_name = "Unknown"
                                
                            display_name = pv_name
                            if not display_name.startswith("ShardX") and not display_name.startswith("BAS"):
                                display_name = f"BAS {display_name}"
                            versions.append({
                                "name": display_name,
                                "browser_version": pv.get("browser_version", pv_name),
                                "bas_version": pv.get("bas_version", ""),
                                "downloaded": False,
                                "download_url": pv.get("download_url"),
                                "local_url": pv.get("local_url"),
                                "bablosoft_url": pv.get("bablosoft_url"),
                                "is_private": True,
                                "path": "-"
                            })
                    else:
                        api_error = private_data.get("message", "API returned success=false")
                else:
                    api_error = f"API returned status {resp.status_code}"
            except ImportError:
                api_error = "Python 'requests' module not installed. Run: pip install requests"
                print(f"[PrivateAPI] {api_error}")
            except Exception as e:
                api_error = f"API connection error: {str(e)}"
                try:
                    from tubecli.core import urllib3_guard
                    urllib3_guard.heal()          # lần sau không vấp lại đúng lỗi này
                except Exception:      # noqa: BLE001
                    pass
                print(f"[PrivateAPI] Error: {e}")

            # 2. Add local fallback versions if they are not in the list
            fallback_versions = [
                {"bas_version": "30.8.0", "browser_version": "153.0.8010.37",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/30.8.0/FastExecuteScript.x64.zip"},
                {"bas_version": "30.7.0", "browser_version": "152.0.7977.83",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/30.7.0/FastExecuteScript.x64.zip"},
                {"bas_version": "30.6.0", "browser_version": "151.0.7922.72",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/30.6.0/FastExecuteScript.x64.zip"},
                {"bas_version": "30.5.0", "browser_version": "150.0.7871.47",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/30.5.0/FastExecuteScript.x64.zip"},
                {"bas_version": "30.2.0", "browser_version": "149.0.7827.54",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/30.2.0/FastExecuteScript.x64.zip"},
                {"bas_version": "30.1.0", "browser_version": "148.0.7778.97",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/30.1.0/FastExecuteScript.x64.zip"},
                {"bas_version": "30.0.0", "browser_version": "147.0.7727.56",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/30.0.0/FastExecuteScript.x64.zip"},
                {"bas_version": "29.9.2", "browser_version": "146.0.7680.80",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/29.9.2/FastExecuteScript.x64.zip"},
                {"bas_version": "29.8.1", "browser_version": "145.0.7632.46",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/29.8.1/FastExecuteScript.x64.zip"},
                {"bas_version": "29.7.0", "browser_version": "144.0.7559.60",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/29.7.0/FastExecuteScript.x64.zip"},
                {"bas_version": "29.5.0", "browser_version": "142.0.7444.60",
                 "download_url": "http://downloads.bablosoft.com/distr/FastExecuteScript64/29.5.0/FastExecuteScript.x64.zip"},
            ]
            
            # BAS ships Windows PE binaries only. Listing it on Linux or macOS
            # offered a download that could never run — and the failure was silent,
            # because nothing downstream checked the platform either.
            from . import shardx_runtime as sx
            if not sx.supports_bas():
                versions = [v for v in versions
                            if str(v.get("name", "")).startswith("ShardX")]
                fallback_versions = []

            existing_bas_versions = set(v.get("bas_version") for v in versions)
            for fv in fallback_versions:
                if fv["bas_version"] not in existing_bas_versions:
                    display_name = fv["browser_version"]
                    if not display_name.startswith("ShardX") and not display_name.startswith("BAS"):
                        display_name = f"BAS {display_name}"
                    versions.append({
                        "name": display_name,
                        "browser_version": fv["browser_version"],
                        "bas_version": fv["bas_version"],
                        "downloaded": False,
                        "download_url": fv["download_url"],
                        "is_private": False,
                        "is_fallback": True,
                        "path": "-"
                    })

            # 2b. ShardX versions this host can actually download. The list used to
            # be hardcoded, so Linux was offered 148.0.7778.97 and 148.0.7778.216 —
            # verified to answer 404, because only the Windows archives for those
            # versions were ever uploaded. Offering an Install button for a
            # guaranteed failure is worse than not listing it.
            # + MỌI nhân ShardX đã cài (24/11/2026): danh sách từng chỉ có bản manifest đang phát hành, nên máy có sẵn
            # 157/156/152 mà chưa có bản mới nhất thì Flow buộc phải tải (tải hỏng = không tạo được hồ sơ) và không chọn
            # được nhân nào khác.
            # getattr: file này còn đi qua hot-patch tới máy lõi cũ — thiếu hàm thì giữ cách cũ, không vỡ route.
            _sx_installed = getattr(sx, "installed_versions", lambda: [])
            _sx_key = getattr(sx, "_version_key", lambda v: tuple(int(x) if x.isdigit() else 0 for x in str(v).split(".")))
            _sx_list = list(dict.fromkeys(list(sx.available_versions()) + list(_sx_installed())))
            _sx_list.sort(key=_sx_key, reverse=True)
            shardx_versions = [
                {"bas_version": f"ShardX-{v}", "browser_version": f"ShardX {v}", "download_url": ""}
                for v in _sx_list
            ]
            for sv in shardx_versions:
                versions.append({
                    "name": sv["browser_version"],
                    "browser_version": sv["browser_version"],
                    "bas_version": sv["bas_version"],
                    "downloaded": False,
                    "download_url": sv["download_url"],
                    "is_private": False,
                    "is_fallback": True,
                    "is_shardx": True,
                    "path": "-"
                })

            # 3. Check local install status — data/script/{bas_version}/
            # plugin.setWorkingFolder(__dirname) in open.js makes plugin look here
            _sx_latest = sx.current_version()
            for v in versions:
                bas_ver = v.get("bas_version", "")
                if not bas_ver:
                    continue
                
                if v.get("is_shardx"):
                    # Resolved per OS now. This used to read %APPDATA% and look for
                    # chrome.exe, so on Linux and macOS an installed engine was
                    # always reported as missing.
                    version_num = bas_ver.replace("ShardX-", "")
                    chrome = sx.binary_path(version_num)
                    installed = bool(chrome and chrome.exists())
                    v["downloaded"] = installed
                    v["path"] = str(chrome.parent) if installed else "-"
                    # Bản ShardX đang phát hành: UI cần phân biệt "mới nhất" với
                    # "bản cũ còn giữ lại", nếu không người dùng không biết nên cài cái nào.
                    v["is_current"] = (version_num == _sx_latest)
                    # Cùng số mà ShardX đã dựng lại → dòng đã cài vẫn cần nút Cài lại.
                    v["rebuild_available"] = bool(installed and v["is_current"]
                                                  and sx.rebuild_available(version_num))
                    v["chromium_version"] = version_num
                    # KHÔNG gắn chữ "mới nhất" vào name: name đi thẳng ra UI, mà UI có
                    # 9 ngôn ngữ — chữ cứng tiếng Việt sẽ chen vào giao diện tiếng Anh.
                    # Badge LATEST (dịch theo ngôn ngữ) đã nói đủ.
                else:
                    script_dir = os.path.join(ext_dir, "data", "script", bas_ver)
                    is_installed = os.path.isdir(script_dir) and os.path.isfile(
                        os.path.join(script_dir, "FastExecuteScript.exe")
                    )
                    
                    v["downloaded"] = is_installed
                    v["path"] = script_dir if is_installed else "-"
            
            # ShardX is the free engine; BAS pulls its fingerprints from an
            # API that needs a licence key, and without one a profile dies at
            # launch with nothing but a line in a log file. Say so up front.
            for v in versions:
                v["requires_key"] = not bool(v.get("is_shardx"))

            # Sort: newest first
            versions.sort(key=lambda x: x.get("bas_version", ""), reverse=True)

            spec = sx.host_spec()
            result = {
                "success": True,
                "versions": versions,
                "bas_key_configured": bool(_get_bas_key()),
                # Platform facts the UI needs in order to explain itself. Without
                # these it had no way to say why a list was empty or why a download
                # would not run, so it said nothing at all.
                "platform": {
                    "os": sys.platform,
                    "arch": platform.machine(),
                    "engine": spec.plat,
                    "supported": spec.supported,
                    "bas_available": sx.supports_bas(),
                },
                # Phiên bản nhân ShardX đang phát hành + đã cài, để UI nói được
                # "có bản mới" thay vì bắt người dùng tự đối chiếu số.
                "engine_update": sx.check_update(),
                # Trình duyệt GỐC cài trên máy (18/12/2026) — chọn được làm nhân khi tạo hồ sơ (local_browser).
                "local_browsers": _local_browsers_safe(),
                "ixbrowser": {"installed": ix_installed},
            }
            if not spec.supported:
                result["platform_error"] = spec.reason
            elif not sx.supports_bas():
                result["platform_note"] = (
                    "BAS engines are Windows-only, so only ShardX is listed here."
                )
            missing_libs = sx.missing_linux_libraries()
            if missing_libs:
                result["missing_libraries"] = missing_libs
                result["missing_libraries_hint"] = (
                    f"ShardX needs shared libraries this system does not have "
                    f"({', '.join(missing_libs[:4])}"
                    f"{'...' if len(missing_libs) > 4 else ''}). "
                    f"On Debian/Ubuntu: sudo apt install -y {sx.LINUX_APT_PACKAGES}"
                )
            if api_error and not any(v.get("is_private") for v in versions):
                result["warning"] = api_error
            return result
                
        except Exception as e:
            import traceback
            traceback.print_exc()
            return {"success": False, "status": "error", "message": str(e), "error": str(e)}

    return await asyncio.to_thread(_fetch)

@router.get("/engine/check-update")
async def api_engine_check_update(force: bool = True):
    """Phiên bản nhân ShardX mới nhất so với bản đã cài.

    force=true bỏ qua cache 30 phút — dùng khi người dùng bấm "Kiểm tra bản mới" và
    muốn biết ngay, thay vì chờ cache hết hạn.
    """
    from . import shardx_runtime as sx

    def _check():
        if force:
            sx.fetch_manifest(force=True)
        info = sx.check_update()
        info["success"] = True
        if info.get("rebuild_available"):
            info["message"] = (f"ShardX đã dựng lại nhân {info['latest']} "
                               f"(bản dựng {info.get('engine_build')}) — cài lại để nhận bản vá.")
        elif info["update_available"]:
            info["message"] = (f"Có nhân mới {info['latest']} "
                               f"(đang cài {info['newest_installed']}).")
        elif not info["installed"]:
            info["message"] = f"Chưa cài nhân nào. Bản mới nhất: {info['latest']}."
        else:
            info["message"] = f"Đang dùng nhân mới nhất ({info['latest']})."
        if not info["manifest_ok"]:
            info["message"] += " (Không đọc được manifest ShardX — đang dùng bản dự phòng.)"
        return info

    return await asyncio.to_thread(_check)


@router.get("/engine/inventory")
async def api_engine_inventory():
    """Nhân nào CÓ trên máy, nhân nào DÙNG ĐƯỢC, và profile mới sẽ ghim vào đâu.

    Chỉ đọc, không chạm mạng, không sửa gì. Có route này để bảng điều khiển nói
    được đúng một câu mà trước đây không ai nói: "BAS đã cài nhưng khoá hết hạn —
    đang dùng ShardX". Trước đó UI chỉ có danh sách phiên bản, nên một nhân đã cài
    mà không mở nổi trông y hệt một nhân lành, và người dùng cứ tạo tiếp profile
    ghim vào nó.

    Dùng lại nguyên shardx_runtime.engine_inventory() chứ không tự tính lại: điểm
    của cả đợt sửa này là chỉ có MỘT chỗ định nghĩa "dùng được". summary chỉ là
    cùng câu trả lời đó viết bằng tiếng Anh cho UI in thẳng.
    """
    from . import shardx_runtime as sx

    def _read():
        inv = sx.engine_inventory()
        engines = inv.get("engines") or []
        usable = [e for e in engines if e.get("usable")]
        bas_all = [e for e in engines if e.get("family") == "bas"]
        bas_usable = [e for e in bas_all if e.get("usable")]

        # why_not của shardx_runtime viết bằng tiếng Việt; summary này là chuỗi
        # tiếng Anh UI in thẳng, nên dựng lại lý do từ các trường có cấu trúc thay
        # vì nhét why_not vào giữa một câu tiếng Anh. Lý do gốc vẫn còn nguyên
        # trong từng mục engines[] cho ai muốn đọc.
        bas_info = inv.get("bas") or {}
        key_info = bas_info.get("key") or {}
        if not bas_info.get("host_supported"):
            bas_reason = "BAS ships Windows binaries only and cannot run on this system"
        elif key_info.get("verdict") == "bad":
            bas_reason = "its fingerprint key was rejected at the last launch (expired or invalid)"
        elif not key_info.get("available"):
            bas_reason = ("no BAS fingerprint key has proven to work here (none is "
                          "configured locally, and the shared key has never opened a "
                          "browser on this machine)")
        else:
            bas_reason = "no usable BAS engine"

        if not engines:
            summary = ("No browser engine is installed on this machine. Download a "
                       "ShardX engine from the Browser page — it is free and needs no key.")
        elif not usable:
            summary = (f"Engines are installed but none can launch right now: {bas_reason}. "
                       f"New profiles will be pinned to {inv.get('default_pin')}, which you "
                       f"can install from the Browser page.")
        elif bas_all and not bas_usable:
            # Chính là ca trên máy này: BAS có 6 bản, không bản nào mở được.
            summary = (f"BAS is installed ({len(bas_all)} version(s)) but not usable — "
                       f"{bas_reason}. ShardX is being used instead; new profiles pin to "
                       f"{inv.get('default_pin')}.")
        else:
            summary = (f"{len(usable)} of {len(engines)} installed engine(s) are usable. "
                       f"New profiles pin to {inv.get('default_pin')}.")

        inv["summary"] = summary
        inv["success"] = True
        return inv

    # engine_inventory() chạm đĩa (quét thư mục engine, đọc engine_state) nên đẩy
    # sang thread — event loop của FastAPI không nên chờ I/O đồng bộ.
    return await asyncio.to_thread(_read)


@router.post("/engine/download/{version}")
async def api_download_engine(version: str, request: Request):
    # Bound for the whole endpoint: both the ShardX and the BAS branch need it,
    # and importing it inside the ShardX branch alone left the BAS branch with an
    # unbound name.
    from . import shardx_runtime as sx

    ext_dir = os.path.dirname(__file__)
    version = version.replace("BAS ", "").replace("BAS-", "").strip()
    
    try:
        body = await request.json()
    except:
        body = {}
    
    # Check if already downloading this version
    if version in download_processes:
        return {"status": "already_downloading", "version": version}
    
    progress_file = os.path.join(ext_dir, "data", "engine", f"{version}.progress.json")
    os.makedirs(os.path.dirname(progress_file), exist_ok=True)
    
    def write_progress(status, percent=0, message=""):
        import json as _json
        data = {"version": version, "status": status, "percent": percent}
        if message:
            # Informational text goes in `message`; `error` is set only when the
            # status really is an error. Everything used to land in `error`, and
            # the UI's poll loop skips any response carrying that field — so the
            # moment the backend reported "Extracting...", the progress bar stopped
            # updating and stopped noticing completion. A long extraction then
            # looked exactly like a frozen download.
            data["message"] = message
            if status == "error":
                data["error"] = message
        try:
            tmp_progress = progress_file + ".tmp"
            with open(tmp_progress, "w") as f:
                _json.dump(data, f, indent=2)
            os.replace(tmp_progress, progress_file)
        except:
            pass
    
    # Write initial progress immediately to prevent startup flicker
    write_progress("downloading", 0, "Initializing download...")
    
    if version.startswith("ShardX-"):
        version_num = version.replace("ShardX-", "").replace("ShardX ", "").strip()
        spec = sx.host_spec()

        # Refuse loudly rather than downloading something that cannot run. This
        # path used to build a Windows URL and an %APPDATA% directory regardless
        # of the OS, which is why a Linux user saw nothing happen at all.
        # preflight also catches a missing `unzip` now — better to say so before
        # the 200 MB transfer than after it.
        blocker = sx.preflight()
        if blocker:
            write_progress("error", 0, blocker)
            return {"success": False, "message": blocker}

        target_dir = sx.engine_dir(version_num)
        os.makedirs(target_dir, exist_ok=True)

        def download_and_extract_shardx():
            import requests
            import shutil

            # Manifest và bucket không đổi cùng lúc, nên thử lần lượt: bản mới nhất
            # nằm ở CDN dưới tên không số, bản cũ nằm sau worker theo số phiên bản.
            candidates = sx.download_candidates(version_num) or [sx.archive_url(version_num)]
            url = candidates[0]
            try:
                write_progress(
                    "downloading", 3,
                    f"Connecting to {'Cloudflare R2 worker' if 'cf-r2' in url else 'ProxyShard CDN'} "
                    f"for {spec.plat}...",
                )

                write_progress("downloading", 5, f"Downloading ShardX engine ({spec.plat})...")

                engine_tmp = os.path.join(ext_dir, "data", "engine")
                os.makedirs(engine_tmp, exist_ok=True)
                tmp_zip = os.path.join(engine_tmp, f"{version}.zip")

                def on_progress(received, total, speed):
                    # Cancelling is a flag, not a signal to a process — raising here
                    # is what actually stops the transfer.
                    if version in download_cancelled:
                        raise RuntimeError("cancelled by user")
                    # received < 0 is the retry signal from the downloader.
                    if received < 0:
                        write_progress("downloading", 5, "Connection dropped — retrying...")
                        return
                    if total <= 0:
                        return
                    pct = min(int((received / total) * 80) + 5, 85)
                    # Show the actual megabytes and speed. A bare percentage that
                    # stops moving is indistinguishable from a frozen program, which
                    # is exactly how a slow 200 MB transfer read to users.
                    write_progress(
                        "downloading", pct,
                        f"{received / 1048576:.0f} / {total / 1048576:.0f} MB "
                        f"({speed / 1048576:.1f} MB/s)",
                    )

                # Resumes across dropped connections instead of restarting the
                # whole 200 MB transfer, and fails fast on a dead socket rather
                # than blocking for the full timeout on every chunk.
                last_err = None
                for i, cand in enumerate(candidates):
                    if version in download_cancelled:
                        raise RuntimeError("cancelled by user")
                    try:
                        if i:
                            # Đường đầu hỏng (404 vì manifest lệch bucket, CDN chặn…)
                            # → nói rõ đang đổi nguồn thay vì báo lỗi rồi dừng.
                            write_progress("downloading", 5,
                                           f"Nguồn {i} không tải được, thử nguồn dự phòng...")
                            try:
                                os.remove(tmp_zip)
                            except OSError:
                                pass
                        sx.download(cand, Path(tmp_zip), on_progress=on_progress)
                        url = cand
                        last_err = None
                        break
                    except RuntimeError:
                        raise                      # người dùng bấm huỷ
                    except Exception as e:
                        last_err = e
                if last_err is not None:
                    raise last_err

                write_progress("extracting", 90, "Extracting ShardX engine...")
                # Cùng số mà đã cài = ShardX DỰNG LẠI bản đó (152.0.7977.65 ra 9/9
                # rồi dựng lại 13/9). Giải đè lên thư mục cũ sẽ để lẫn file hai
                # bản dựng, và trên Windows chết giữa chừng nếu chrome.exe đang
                # chạy. Nên giải vào thư mục bên cạnh rồi mới đổi chỗ.
                reinstall = sx.is_installed(version_num)
                extract_to = Path(str(target_dir) + ".new") if reinstall else Path(target_dir)
                try:
                    if reinstall:
                        shutil.rmtree(extract_to, ignore_errors=True)
                    # Goes through shardx_runtime: on POSIX it uses the system
                    # unzip and then restores exec bits, because zipfile drops
                    # symlinks and permissions and the engine will not launch.
                    sx.extract(Path(tmp_zip), extract_to)
                    if reinstall:
                        old_dir = Path(str(target_dir) + ".old")
                        shutil.rmtree(old_dir, ignore_errors=True)
                        try:
                            os.replace(target_dir, old_dir)
                        except OSError:
                            shutil.rmtree(extract_to, ignore_errors=True)
                            raise RuntimeError(
                                f"ShardX {version_num} is still in use by an open browser. "
                                f"Close every browser profile, then install again.")
                        os.replace(extract_to, target_dir)
                        shutil.rmtree(old_dir, ignore_errors=True)
                except Exception as e:
                    try:
                        os.remove(tmp_zip)
                    except OSError:
                        pass
                    write_progress("error", 0, str(e)[:300])
                    return

                try:
                    os.remove(tmp_zip)
                except OSError:
                    pass

                # Confirm the thing we just installed is actually runnable, rather
                # than reporting success because the extract did not raise.
                chrome = sx.binary_path(version_num)
                if not (chrome and chrome.exists()):
                    write_progress(
                        "error", 0,
                        f"Extracted, but no ShardX executable was found at "
                        f"{chrome}. The archive layout may have changed.",
                    )
                    return

                # The fingerprint library ships separately from the engine and was
                # never fetched. Without it the launcher finds no fingerprint file,
                # skips --fingerprint-profile entirely, and the profile runs with
                # the engine's real fingerprint — the one thing a profile exists to
                # prevent.
                # Dấu cài đặt: engine_build + grease + TLS của ĐÚNG đợt này.
                # browser_manager.js đọc nó để kéo UA/Client Hints/TLS của hồ sơ
                # về khớp nhân; thiếu nó hồ sơ cũ khai Chrome 149 trên nhân 152.
                sx.write_install_stamp(version_num)

                if not sx.fingerprints_installed() or sx.fingerprints_outdated():
                    write_progress("extracting", 93, "Installing ShardX fingerprint library...")
                    if not sx.install_fingerprints():
                        write_progress("extracting", 94,
                                       "Warning: fingerprint library could not be installed; "
                                       "profiles would use the engine's own fingerprint.")

                missing = sx.missing_linux_libraries()
                if missing:
                    # Chromium will not start without these, so install them the
                    # same way as unzip rather than ending on a green "completed"
                    # for an engine that cannot run.
                    write_progress("extracting", 95,
                                   f"Installing {len(missing)} required system libraries...")
                    # Per-package, not one apt call for the whole list:
                    # on Ubuntu 24.04 the single unresolvable name
                    # libasound2 aborted the transaction and took the
                    # other thirteen libraries down with it.
                    sx.install_chromium_libs()
                    missing = sx.missing_linux_libraries()
                if missing:
                    write_progress(
                        "completed", 100,
                        f"Installed, but {len(missing)} system libraries are still "
                        f"missing so the engine will not start yet. Run: "
                        f"{sx.manual_install_hint(sx.LINUX_APT_PACKAGES.split())}",
                    )
                    return

                write_progress("completed", 100)
                return

            except Exception as e:
                write_progress("error", 0, f"Download failed: {str(e)[:300]}")
                return
        
        def run_bg_shardx():
            # Clear any stale cancel from a previous attempt, or this download would
            # abort immediately on its first progress callback.
            download_cancelled.discard(version)
            download_processes[version] = True
            try:
                download_and_extract_shardx()
            finally:
                download_processes.pop(version, None)
                download_cancelled.discard(version)
        
        threading.Thread(target=run_bg_shardx, daemon=True).start()
        return {"status": "started", "version": version}

    download_url = body.get("download_url", "")
    bas_version = body.get("bas_version") or version

    # BAS ships Windows PE binaries. The engine list no longer offers it elsewhere,
    # but this endpoint is reachable directly, and downloading 150 MB of Windows
    # executables onto a Linux box only to have nothing happen is exactly the
    # silent failure this whole change exists to remove.
    if not sx.supports_bas():
        msg = (f"BAS engines only run on Windows; this machine is {sys.platform}. "
               f"Use a ShardX engine instead — it has a native build for this platform.")
        write_progress("error", 0, msg)
        return {"success": False, "message": msg}

    # If no download_url provided, construct Security Browser URL
    if not download_url:
        download_url = f"http://downloads.bablosoft.com/distr/FastExecuteScript64/{bas_version}/FastExecuteScript.x64.zip"
    
    # Extract to data/script/ — plugin.setWorkingFolder(__dirname) in open.js
    # makes the plugin look here for engines
    target_dir = os.path.join(ext_dir, "data", "script", bas_version)
    
    # Ensure directories exist
    # CRITICAL: We MUST create the data/engine/{bas_version} directory
    # The plugin checks for its existence to skip downloading
    engine_dir = os.path.join(ext_dir, "data", "engine", bas_version)
    os.makedirs(engine_dir, exist_ok=True)
    os.makedirs(target_dir, exist_ok=True)
    
    # Build fallback Security Browser URL
    fallback_url = f"http://downloads.bablosoft.com/distr/FastExecuteScript64/{bas_version}/FastExecuteScript.x64.zip"
    
    def download_and_extract():
        import zipfile
        import requests
        
        # Try local_url first, then Cloudflare R2 proxy, then fallback to Bablosoft
        urls_to_try = []
        if download_url and download_url != fallback_url:
            urls_to_try.append(("local", download_url))
            
        # Cloudflare R2 proxy worker domain (uses user's workers.dev subdomain)
        cf_subdomain = "tubecli"
        cf_proxy_url = f"https://cf-r2-worker.{cf_subdomain}.workers.dev/distr/FastExecuteScript64/{bas_version}/FastExecuteScript.x64.zip"
        urls_to_try.append(("cloudflare_r2", cf_proxy_url))
        
        urls_to_try.append(("security_browser", fallback_url))
        
        for url_label, url in urls_to_try:
            try:
                write_progress("downloading", 3, f"Trying {url_label} server...")
                
                # verify defaults to True. It was disabled here, on a download whose
                # contents are then executed — anyone able to intercept the
                # connection could have swapped the engine for their own binary.
                resp = requests.get(url, stream=True, timeout=300)
                if resp.status_code != 200:
                    if url_label == "local":
                        write_progress("downloading", 3, f"Local server returned {resp.status_code}, switching to Cloudflare R2 proxy...")
                        continue
                    elif url_label == "cloudflare_r2":
                        write_progress("downloading", 3, f"Cloudflare R2 proxy returned {resp.status_code}, switching to Security Browser CDN...")
                        continue
                    write_progress("error", 0, f"HTTP {resp.status_code} from {url}")
                    return
                
                total_size = int(resp.headers.get("content-length", 0))
                downloaded = 0
                
                write_progress("downloading", 5, f"Downloading from {url_label} server...")
                
                tmp_zip = os.path.join(ext_dir, "data", "engine", f"{bas_version}.zip")
                with open(tmp_zip, "wb") as f:
                    for chunk in resp.iter_content(chunk_size=1024 * 256):
                        if chunk:
                            f.write(chunk)
                            downloaded += len(chunk)
                            if total_size > 0:
                                pct = int((downloaded / total_size) * 80) + 5
                                write_progress("downloading", min(pct, 85))
                
                write_progress("extracting", 90)
                
                try:
                    with zipfile.ZipFile(tmp_zip, "r") as zf:
                        zf.extractall(target_dir)
                except zipfile.BadZipFile:
                    try:
                        os.remove(tmp_zip)
                    except:
                        pass
                    if url_label == "local":
                        write_progress("downloading", 3, "Local file corrupt, switching to Cloudflare R2 proxy...")
                        continue
                    elif url_label == "cloudflare_r2":
                        write_progress("downloading", 3, "Cloudflare R2 file corrupt, switching to Security Browser CDN...")
                        continue
                    write_progress("error", 0, "Downloaded file is not a valid ZIP archive")
                    return
                
                try:
                    os.remove(tmp_zip)
                except:
                    pass
                
                write_progress("completed", 100)
                return
                
            except Exception as e:
                if url_label == "local":
                    write_progress("downloading", 3, f"Local server failed, switching to Cloudflare R2 proxy...")
                    continue
                elif url_label == "cloudflare_r2":
                    write_progress("downloading", 3, f"Cloudflare R2 proxy failed, switching to Security Browser CDN...")
                    continue
                write_progress("error", 0, str(e)[:300])
                return
        
        write_progress("error", 0, "All download servers failed")
    
    # Run download in background thread
    def run_bg():
        download_cancelled.discard(version)
        download_processes[version] = True
        try:
            download_and_extract()
        finally:
            download_processes.pop(version, None)
            download_cancelled.discard(version)
    
    threading.Thread(target=run_bg, daemon=True).start()
    return {"status": "started", "version": version}

@router.post("/engine/cancel/{version}")
async def api_cancel_engine(version: str):
    """Ask an in-flight engine download to stop.

    This used to treat download_processes[version] as a subprocess and call
    proc.pid — but both download paths store the literal True and run in a thread,
    so cancelling answered 500 with "'bool' object has no attribute 'pid'". There
    is no process to kill; the download loop watches this flag instead.
    """
    version = version.replace("BAS ", "").replace("BAS-", "").strip()
    if version in download_processes:
        download_cancelled.add(version)
        download_processes.pop(version, None)
        return {"status": "cancelled"}
    return {"status": "not_running"}

@router.get("/engine/status/{version}")
async def api_engine_status(version: str):
    import os
    import json
    
    ext_dir = os.path.dirname(__file__)
    version = version.replace("BAS ", "").replace("BAS-", "").strip()
    # Find bas_version from the name if needed, but UI sends the same name
    # We check if a .progress.json exists in data/engine/BAS_VERSION or just data/engine/
    # But bas_version is unknown here unless we fetch from engine/versions again.
    # For now, let's assume open.js writes to data/engine/{version}.progress.json
    
    progress_file = os.path.join(ext_dir, "data", "engine", f"{version}.progress.json")
    is_running = version in download_processes
    
    if os.path.exists(progress_file):
        try:
            with open(progress_file, "r") as f:
                data = json.load(f)
                data["is_running"] = is_running
                return data
        except:
            return {"status": "downloading", "percent": 0, "is_running": is_running}
    
    return {"status": "unknown", "percent": 0, "is_running": is_running}


@router.get("/2fa")
async def api_get_2fa(secret: str = ""):
    """Generate a live 6-digit TOTP code from a base32 secret."""
    if not secret:
        raise HTTPException(400, "Missing 'secret' query parameter")
    try:
        import pyotp
        import time
        # Clean up the secret: remove spaces, uppercase
        clean_secret = secret.replace(" ", "").upper()
        totp = pyotp.TOTP(clean_secret)
        code = totp.now()
        remaining = 30 - (int(time.time()) % 30)
        return {"code": code, "time": int(time.time()), "remaining": remaining}
    except Exception as e:
        raise HTTPException(500, f"Failed to generate TOTP: {str(e)}")

# ── Chrome Extension Communication ──

import time

# Store connected extensions: token -> {"last_seen": float, "queue": list, "results": dict}
browser_extensions = {}

class BrowserCommandResult(BaseModel):
    token: str
    commandId: str
    action: str
    success: bool
    result: Optional[Any] = None
    error: Optional[str] = None

class RegisterRequest(BaseModel):
    token: str
    userAgent: str
    timestamp: int

@router.post("/register")
async def api_register_browser(req: RegisterRequest):
    browser_extensions[req.token] = {"last_seen": time.time(), "queue": [], "results": {}}
    return {"success": True}

@router.delete("/extensions/{token}")
async def api_disconnect_browser(token: str):
    if token in browser_extensions:
        del browser_extensions[token]
    return {"success": True}

@router.get("/extensions")
async def api_get_browser_extensions():
    now = time.time()
    active = []
    # Clean up dead extensions (inactive > 60s)
    for token, data in list(browser_extensions.items()):
        if now - data["last_seen"] < 60:
            active.append({"token": token, "last_seen": data["last_seen"]})
        else:
            del browser_extensions[token]
    return {"extensions": active}

@router.get("/commands/{token}")
async def api_get_commands(token: str):
    if token not in browser_extensions:
        browser_extensions[token] = {"last_seen": time.time(), "queue": [], "results": {}}
    else:
        browser_extensions[token]["last_seen"] = time.time()
        
    if browser_extensions[token]["queue"]:
        cmd = browser_extensions[token]["queue"].pop(0)
        return {"command": cmd}
    return {"command": None}

@router.post("/commands/{token}")
async def api_post_command(token: str, command: dict):
    if token not in browser_extensions:
        browser_extensions[token] = {"last_seen": time.time(), "queue": [], "results": {}}
    
    if "id" not in command:
        import uuid
        command["id"] = str(uuid.uuid4())[:8]
        
    browser_extensions[token]["queue"].append(command)
    return {"success": True, "command_id": command["id"]}

@router.post("/result")
async def api_post_result(result: BrowserCommandResult):
    token = result.token
    if token in browser_extensions:
        browser_extensions[token]["last_seen"] = time.time()
        browser_extensions[token]["results"][result.commandId] = result.model_dump()
        return {"success": True}
    return {"success": False, "error": "Token not found"}

@router.get("/result/{token}/{command_id}")
async def api_get_result(token: str, command_id: str):
    if token in browser_extensions:
        if command_id in browser_extensions[token]["results"]:
            res = browser_extensions[token]["results"].pop(command_id) # Consume result
            return {"ready": True, **res}
    return {"ready": False}


# ── Browser Preview (WebSocket & Canvas proxy) ──

import logging
_preview_processes = {}


def _resolve_profile_for_port(port):
    """Profile của preview đang chạy ở PORT này (None nếu không có / proc đã chết).

    Dùng cho GUEST scope (workspace chia sẻ): endpoint địa chỉ theo port (screenshot/
    ws) không mang profile, nên map port→profile qua đây để chặn port ngoài phạm vi.
    Reap luôn proc chết như is_profile_running.
    """
    try:
        port = int(port)
    except Exception:
        return None
    dead, prof = [], None
    for sid, info in list(_preview_processes.items()):
        proc = info.get("proc")
        if proc is not None and proc.poll() is not None:
            dead.append(sid)
            continue
        if info.get("port") == port:
            prof = info.get("profile")
    for sid in dead:
        _preview_processes.pop(sid, None)
    return prof


def _resolve_port_for_profile(profile):
    """Port của preview đang chạy cho PROFILE này (None nếu không có / proc đã chết).

    Ngược với _resolve_profile_for_port: dùng cho attach-file (guest kéo file trong Nhóm
    lên browser) khi client chỉ biết profile (node.data.profile) — server tự tìm port
    đang chạy, client KHÔNG được chỉ định port (chống SSRF tới port tuỳ ý).
    """
    if not profile:
        return None
    profile = str(profile)
    dead, port = [], None
    for sid, info in list(_preview_processes.items()):
        proc = info.get("proc")
        if proc is not None and proc.poll() is not None:
            dead.append(sid)
            continue
        if str(info.get("profile")) == profile:
            port = info.get("port")
    for sid in dead:
        _preview_processes.pop(sid, None)
    return port


# Cái chết của một preview, ghi lại NGAY LÚC nó xảy ra. Khoá theo profile; chỉ giữ
# bản ghi mới nhất vì đó là bản duy nhất liên quan tới lần mở vừa hỏng.
_preview_deaths: Dict[str, dict] = {}


def _oom_kill_counter() -> Optional[int]:
    """Số lần nhân hệ điều hành đã giết một tiến trình vì hết RAM, hoặc None.

    /proc/vmstat là bộ đếm TOÀN MÁY, đọc được không cần quyền root và có từ nhân
    4.13 — khác dmesg (thường bị kernel.dmesg_restrict chặn) và khác cgroup
    memory.events (chỉ đếm khi có giới hạn cgroup, mà VPS thường không đặt). Lấy
    hiệu số trước/sau một lần mở là bằng chứng chắc chắn: có ai đó vừa bị giết vì
    hết RAM trong đúng khoảng thời gian ấy.
    """
    try:
        with open("/proc/vmstat", "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if line.startswith("oom_kill "):
                    return int(line.split()[1])
    except Exception:
        pass
    # cgroup v2: máy có đặt giới hạn RAM cho service thì bộ đếm nằm ở đây.
    for path in ("/sys/fs/cgroup/memory.events", "/sys/fs/cgroup/memory.events.local"):
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    if line.startswith("oom_kill "):
                        return int(line.split()[1])
        except Exception:
            continue
    return None


def _watch_preview_death(proc, profile, ram_start, oom_start):
    """Theo tiến trình preview tới lúc chết rồi ghi lại VÌ SAO.

    Hai thứ chỉ đo được khi tiến trình còn sống hoặc vừa chết: ĐÁY RAM trong lúc nó
    chạy, và mã thoát thật. Đọc RAM sau khi mọi thứ đã chết thì luôn thấy dư dả —
    đó chính là chỗ làm người dùng tưởng không phải lỗi RAM.
    """
    ram_low = ram_start
    try:
        while proc.poll() is None:
            cur = _available_ram_mb()
            if cur is not None and (ram_low is None or cur < ram_low):
                ram_low = cur
            time.sleep(2)
        code = proc.returncode
        oom_end = _oom_kill_counter()
        oom_delta = (oom_end - oom_start) if (oom_end is not None and oom_start is not None) else None
        _preview_deaths[str(profile)] = {
            "at": time.time(), "code": code,
            "ram_start": ram_start, "ram_low": ram_low,
            "oom_delta": oom_delta,
            # SIGKILL mà KHÔNG phải do ta gửi: gần như luôn là nhân hệ điều hành thu
            # hồi vì hết RAM. Người dùng bấm dừng thì đi đường terminate() (SIGTERM).
            "sigkilled": code == -9,
        }
        preview_logger.info(
            "preview %s chết: code=%s ram_start=%s ram_low=%s oom_delta=%s",
            profile, code, ram_start, ram_low, oom_delta)
    except Exception as e:
        preview_logger.debug("watch_preview_death %s: %s", profile, e)


def _oom_death_reason(profile, max_age_sec: int = 180) -> Optional[dict]:
    """Lần mở vừa rồi có bị giết vì hết RAM không — dict lý do, hay None.

    Bằng chứng, theo thứ tự chắc chắn giảm dần: bộ đếm oom_kill của nhân tăng trong
    đúng khoảng phiên chạy; hoặc tiến trình nhận SIGKILL mà ta không gửi.
    """
    note = _preview_deaths.get(str(profile or ""))
    if not note:
        return None
    if (time.time() - float(note.get("at") or 0)) > max_age_sec:
        return None
    oom_delta = note.get("oom_delta")
    if not (note.get("sigkilled") or (oom_delta is not None and oom_delta > 0)):
        return None
    low = note.get("ram_low")
    started = note.get("ram_start")
    now = _available_ram_mb()
    bits = []
    if started is not None:
        bits.append(f"lúc mở còn {int(started)} MB")
    if low is not None:
        bits.append(f"lúc chạy tụt xuống {int(low)} MB")
    when = " (" + ", ".join(bits) + ")" if bits else ""
    msg = (
        f"Hệ điều hành đã tắt trình duyệt vì máy hết RAM{when}. "
        + (f"Bây giờ đồng hồ RAM báo còn {int(now)} MB trống chính là vì trình duyệt "
           "đã bị tắt và trả lại phần nó đang dùng — không phải vì máy đủ RAM. "
           if now is not None else
           "RAM báo trống ở thời điểm này là RAM vừa được trả lại sau khi trình duyệt bị tắt. ")
        + "Mở ít trình duyệt cùng lúc hơn, hoặc nâng RAM cho máy chủ."
    )
    return {
        "reason": "oom",
        "message_vi": msg,
        "free": int(low) if low is not None else (int(started) if started is not None else None),
        "detail": (f"exit_code={note.get('code')} ram_start={started}MB ram_low={low}MB "
                   f"oom_kill_delta={oom_delta} ram_now={now}MB"),
        "at": note.get("at"),
    }


def _preview_tail_for_profile(profile, n=15):
    """Vài dòng stdout CUỐI của tiến trình node preview cho PROFILE này (nếu còn sổ).

    launch_preview cất deque early_output vào _preview_processes[...] để đường
    /preview/last-error gom được nhật ký THẬT vào `detail` (không rỗng). Đọc thôi,
    không reap — proc có thể đã chết nhưng deque vẫn còn nội dung thread reader đổ vào.
    """
    prof = str(profile or "")
    if not prof:
        return ""
    try:
        for info in list(_preview_processes.values()):
            if str(info.get("profile")) == prof:
                buf = info.get("early_output")
                if buf:
                    return "\n".join(list(buf)[-n:])
    except Exception:
        pass
    return ""

# ── Node dependency bootstrap ────────────────────────────────────────────────
# The extension installs its npm packages in on_enable(), which runs once. A host
# that had no Node at that moment — the normal case on Linux, where the installer
# adds Node in the same run — therefore never got them, and nothing ever retried.
# Install them on demand instead, in the background, because the playwright
# postinstall pulls browser binaries and takes minutes.
_deps_state = {"running": False, "done": False, "error": None, "log": []}


def browser_deps_installed() -> bool:
    return os.path.isdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "node_modules"))


def start_browser_deps_install() -> dict:
    """Kick off `npm install` for this extension unless it is already running."""
    import shutil as _shutil
    import threading

    if browser_deps_installed():
        return {"status": "installed"}
    if _deps_state["running"]:
        return {"status": "installing"}

    npm = _shutil.which("npm")
    if not npm:
        return {"status": "error",
                "message": "Node.js (npm) is not installed, so browser automation "
                           "cannot be set up. Install Node.js from https://nodejs.org "
                           "or your package manager, then try again."}

    ext_dir = os.path.dirname(os.path.abspath(__file__))
    _deps_state.update({"running": True, "done": False, "error": None, "log": []})

    def run():
        try:
            proc = subprocess.Popen(
                [npm, "install", "--no-audit", "--no-fund"],
                cwd=ext_dir, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, encoding="utf-8", errors="replace",
            )
            for line in proc.stdout:
                line = line.rstrip()
                if line:
                    _deps_state["log"] = (_deps_state["log"] + [line])[-40:]
            proc.wait()
            if proc.returncode != 0 or not browser_deps_installed():
                tail = "\n".join(_deps_state["log"][-8:]) or "(no output)"
                _deps_state["error"] = f"npm install failed (exit {proc.returncode}).\n{tail}"
            else:
                _deps_state["done"] = True
        except Exception as e:
            _deps_state["error"] = str(e)
        finally:
            _deps_state["running"] = False

    threading.Thread(target=run, daemon=True).start()
    return {"status": "installing"}


@router.get("/deps/status")
async def api_browser_deps_status():
    """Whether browser automation dependencies are present or being installed."""
    return {
        "installed": browser_deps_installed(),
        "installing": _deps_state["running"],
        "error": _deps_state["error"],
        "log": _deps_state["log"][-8:],
    }


@router.post("/deps/install")
async def api_browser_deps_install():
    return start_browser_deps_install()
preview_logger = logging.getLogger("Browser.Preview")


# ── Preflight cho /preview/launch ────────────────────────────────────────────
# Kiểm TRƯỚC khi tốn công spawn node + Chromium. Chắc chắn hỏng thì trả lý do CỤ
# THỂ để cloud hiện thẳng (không mở WebSocket rồi đóng câm như trước). Mọi nhánh
# trả dict {reason, message_vi, detail, ...} HOẶC None (mở được). KHÔNG BAO GIỜ
# ném — đo sai / không đo được thì cho qua, thà không báo còn hơn đoán bừa.
#
# Đặt ngay trong routes.py (không tách module riêng) vì bản vá nóng chỉ đẩy
# routes.py→browser_routes.py sang VPS; một module mới sẽ không được ship và
# preflight sẽ câm trên đúng cái máy cần nó nhất.

# RAM ước lượng cho MỘT phiên preview: cây ShardX Chromium (browser+zygote+gpu+
# renderer) ~350–500MB + node/Playwright ~80–120MB. CHƯA đo trên Linux thật (máy
# build là Windows, không chạy được nhân ShardX Linux) — đây là ước lượng kiến
# trúc, PHẢI đo lại trên VPS: `ps -o rss --ppid <node_pid>` cộng lại + RSS node
# cha, rồi đặt env TUBECLI_PREVIEW_SESSION_MB=<số đo được>.
# Một phiên Chromium THẬT (zygote + gpu + renderer cho một tab có nội dung) tốn
# 600–900 MB, không phải 450. Con số cũ quá lạc quan nên bộ chặn cho qua cả trình
# duyệt thứ ba rồi cả ba cùng bị nhân hệ điều hành giết — người dùng chỉ thấy
# "không nối được cổng". Thà từ chối sớm kèm câu nói rõ còn bao nhiêu RAM.
# Đổi bằng biến môi trường TUBECLI_PREVIEW_SESSION_MB khi máy có RAM rộng.
PREVIEW_SESSION_MB_DEFAULT = 800


def _preview_session_mb() -> int:
    try:
        v = int(os.environ.get("TUBECLI_PREVIEW_SESSION_MB", "") or 0)
        return v if v > 0 else PREVIEW_SESSION_MB_DEFAULT
    except Exception:
        return PREVIEW_SESSION_MB_DEFAULT


def _available_ram_mb() -> Optional[int]:
    """RAM khả dụng (MB) hay None nếu không đọc được. Trên Linux
    psutil.virtual_memory().available đọc /proc/meminfo MemAvailable — <1ms, không
    chặn. Không có psutil thì trả None (bỏ qua, không đoán)."""
    try:
        import psutil
        return int(psutil.virtual_memory().available // (1024 * 1024))
    except Exception:
        return None


def _minutes_since(value) -> Optional[int]:
    """Số phút từ mốc bắt đầu tới giờ. Nhận epoch float/int (bản ghi preview) hoặc
    chuỗi ISO (started_at của agent). None nếu không parse được."""
    try:
        import time as _t
        if value is None:
            return None
        if isinstance(value, (int, float)):
            return max(0, int((_t.time() - float(value)) / 60))
        from datetime import datetime
        started = datetime.fromisoformat(str(value))
        return max(0, int((datetime.now() - started).total_seconds() / 60))
    except Exception:
        return None


def _low_memory_reason(avail_mb, session_mb, in_flight_others: int = 0):
    """Không đủ RAM cho một phiên mới (cộng phần các phiên đang mở song song sẽ
    chiếm). Đây chính là "từ chối mở browser thứ ba khi RAM đã cạn" thay vì mở rồi
    cả mấy cái cùng chết câm."""
    if avail_mb is None:
        return None
    need = int(session_mb) * (1 + max(0, int(in_flight_others)))
    if avail_mb < need:
        return {
            "reason": "low_memory",
            "free": int(avail_mb),
            "need": int(need),
            "session_mb": int(session_mb),
            "message_vi": (
                f"Máy còn {int(avail_mb)} MB RAM, mở một trình duyệt cần khoảng "
                f"{int(need)} MB. Đóng bớt trình duyệt/việc đang chạy hoặc nâng RAM "
                f"rồi thử lại."
            ),
            "detail": (
                f"MemAvailable={int(avail_mb)}MB need={int(need)}MB "
                f"session={int(session_mb)}MB inflight_others={int(in_flight_others)}"
            ),
        }
    return None


def _preview_busy_reason(profile, preview_sessions, instances):
    """Profile có phiên SỐNG không (agent điều khiển / khung khác trên canvas)?

    Đây là ranh giới "không được giết phiên của người khác": phải BÁO, không
    force-kill. `instances` là các bản ghi của browser_process_manager (kèm
    _process, _agent_id, started_at). `preview_sessions` là _preview_processes
    (session_id -> {proc, profile, started_at, ...}). Trả dict lý do hoặc None.
    """
    profile = str(profile)
    # 1) Agent (hoặc lần mở tay từ dashboard) đang chạy browser trên profile này.
    for inst in (instances or []):
        try:
            if str(inst.get("profile")) != profile:
                continue
            proc = inst.get("_process")
            if proc is None or proc.poll() is not None:
                continue                      # đã chết — không tính là bận
            agent_id = inst.get("_agent_id")
            mins = _minutes_since(inst.get("started_at"))
            when = f" (mở {mins} phút trước)" if mins is not None else ""
            if agent_id:
                return {
                    "reason": "profile_busy", "by": "agent",
                    "who": str(agent_id), "mins": mins, "profile": profile,
                    "message_vi": (
                        f"Profile «{profile}» đang được agent «{agent_id}» điều "
                        f"khiển{when}. Chờ nó xong hoặc dừng phiên đó rồi thử lại."
                    ),
                    "detail": (
                        f"agent_id={agent_id} pid={inst.get('pid')} "
                        f"started_at={inst.get('started_at')}"
                    ),
                }
            return {
                "reason": "profile_busy", "by": "manual",
                "who": None, "mins": mins, "profile": profile,
                "message_vi": (
                    f"Profile «{profile}» đang được mở ở nơi khác trên máy này"
                    f"{when}. Đóng phiên đó rồi thử lại."
                ),
                "detail": f"manual pid={inst.get('pid')} started_at={inst.get('started_at')}",
            }
        except Exception:
            continue
    # 2) Một khung preview khác trên canvas đang mở đúng profile này.
    for sid, info in list((preview_sessions or {}).items()):
        try:
            proc = info.get("proc")
            if proc is not None and proc.poll() is not None:
                continue                      # phiên chết — reap ở nơi khác, bỏ qua
            if str(info.get("profile")) != profile:
                continue
            mins = _minutes_since(info.get("started_at"))
            when = f" (mở {mins} phút trước)" if mins is not None else ""
            return {
                "reason": "profile_busy", "by": "frame",
                "who": None, "mins": mins, "profile": profile,
                "message_vi": (
                    f"Profile «{profile}» đang mở ở một khung khác trên canvas"
                    f"{when}. Đóng khung kia trước rồi thử lại."
                ),
                "detail": f"preview_session={sid} port={info.get('port')}",
            }
        except Exception:
            continue
    return None


# ── XEM GHÉP một phiên đang chạy (không giết ai) ───────────────────────
# _preview_busy_reason ở trên cố ý CHỈ BÁO. Nhưng "báo" không được là ngõ cụt: lượt
# chạy theo lịch mở Chromium qua open.js với --remote-debugging-port=0 (open.js:1075),
# nên CHÍNH Chromium ghi cổng CDP của nó vào <profile>/DevToolsActivePort. Không ai
# đọc file đó cho phiên theo lịch — nó là thứ duy nhất cho phép NHÌN phiên agent thay
# vì phải dừng nó. Nối vào KHÔNG giết gì cả, nên ranh giới "không giết phiên của
# người khác" (docstring _preview_busy_reason) vẫn nguyên vẹn: dừng vẫn là một quyết
# định TÁCH BIỆT do người bấm.


def _profile_storage_dir(profile):
    from .profile_manager import PROFILES_DIR
    return os.path.join(PROFILES_DIR, str(profile))


def _epoch_of(value):
    """started_at → epoch giây. Nhận float (bản ghi preview) hoặc ISO (instance)."""
    try:
        if value is None:
            return None
        if isinstance(value, (int, float)):
            return float(value)
        from datetime import datetime
        return datetime.fromisoformat(str(value)).timestamp()
    except Exception:
        return None


def _devtools_active_port(profile):
    """(cổng, mtime) mà Chromium TỰ ghi ở <profile>/DevToolsActivePort.

    Dòng đầu là cổng, dòng sau là đường dẫn WebSocket — đọc đúng dòng đầu, y như
    boundCdpPort() trong preview_server.cjs. (0, None) khi không có file.
    """
    try:
        path = os.path.join(_profile_storage_dir(profile), "DevToolsActivePort")
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            first = f.readline().strip()
        return int(first), os.path.getmtime(path)
    except Exception:
        return 0, None


def _cdp_alive(port, timeout=1.5):
    """Cổng CDP này có Chromium THẬT đang nghe không.

    ĐÚNG một phép thử, và là phép thử đã có sẵn: cdpAlive() của preview_server.cjs —
    GET /json/version trên 127.0.0.1, chỉ 200 mới tính là sống. Lý do nằm ngay ở comment
    của nó (khối dọn file cổng lúc khởi động): cổng ephemeral được hệ điều hành CẤP
    LẠI, nên một file cổng còn sót trỏ vào browser của NGƯỜI KHÁC. Tin file mà không
    thử = mời người dùng xem nhầm profile.
    """
    try:
        port = int(port)
    except Exception:
        return False
    if port <= 0:
        return False
    try:
        import http.client
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
        try:
            conn.request("GET", "/json/version")
            return conn.getresponse().status == 200
        finally:
            try:
                conn.close()
            except Exception:
                pass
    except Exception:
        return False


def _cdp_port_pid(port):
    """PID đang NGHE ở cổng này, hay None khi không tra được (thiếu psutil/quyền).

    None nghĩa là "không biết", KHÔNG phải "sai" — người gọi phải coi đó là thiếu
    bằng chứng chứ không phải bằng chứng ngược, kẻo trên máy không tra được cổng thì
    không bao giờ xem ghép được.
    """
    try:
        import psutil
        listen = getattr(psutil, "CONN_LISTEN", "LISTEN")
        for c in psutil.net_connections(kind="inet"):
            try:
                if c.status == listen and c.laddr and int(c.laddr.port) == int(port):
                    return c.pid
            except Exception:
                continue
    except Exception:
        return None
    return None


def _pid_in_tree(pid, root_pid):
    """pid có nằm trong cây tiến trình của root_pid không (chính nó hoặc con cháu).

    Bản ghi instance giữ pid của TIẾN TRÌNH NODE (open.js); Chromium là con của nó,
    nên pid nghe cổng CDP gần như không bao giờ bằng pid trong bản ghi.
    """
    try:
        import psutil
        if int(pid) == int(root_pid):
            return True
        for anc in psutil.Process(int(pid)).parents():
            if anc.pid == int(root_pid):
                return True
    except Exception:
        return False
    return False


def _profile_maybe_held(profile) -> bool:
    """Phép thử RẺ trước khi quét mọi tiến trình (quét trên Windows mất 3–5 s): Chromium đang giữ hồ sơ thì
    Windows khoá file «lockfile» trong thư mục hồ sơ (mở ra là PermissionError), POSIX có symlink
    SingletonLock. Không có dấu đó → chắc chắn không ai giữ. Có dấu (kể cả khoá cũ sót lại) → đi quét."""
    d = _profile_storage_dir(profile)
    if os.name == "nt":
        f = os.path.join(d, "lockfile")
        if not os.path.lexists(f):
            return False
        try:
            fd = os.open(f, os.O_RDWR)
            os.close(fd)
            return False                      # mở được = khoá cũ sót lại, không ai giữ
        except OSError:
            return True
    return os.path.lexists(os.path.join(d, "SingletonLock"))


def _untracked_holder(profile) -> Optional[dict]:
    """Chromium CHÍNH đang mở thư mục hồ sơ này — gọi khi sổ (agent + live view) KHÔNG có phiên sống nào cho
    nó, nên thứ tìm thấy là trình duyệt NGOÀI SỔ: sót lại qua lần khởi động lại TubeCLI. Hai loại, phải tách:
      • còn người lái (có kết nối ESTABLISHED vào cổng CDP của nó): core/muse.py CỐ Ý nối lại đúng loại này
        (_cdp_port_from_processes) để vẽ ảnh tiếp sau khi restart → BẬN, không được giết;
      • không ai lái → bỏ hoang, dọn được.
    Trước đây preflight không nhìn thấy cả hai: Windows thì Chrome mới thấy hồ sơ đang mở → chuyển lệnh sang
    con cũ rồi thoát → «Failed to launch the browser process» ×3 (máy Windows, hồ sơ «muse», 7/10/2026).
    Trả {pid, started_at (epoch), cdp_port (0 = không nối được), cdp_clients} hay None."""
    try:
        if not _profile_maybe_held(profile):
            return None
    except Exception:
        pass
    try:
        import psutil
    except Exception:
        return None
    try:
        target = os.path.normcase(os.path.realpath(_profile_storage_dir(profile)))
    except Exception:
        return None
    for p in psutil.process_iter(["pid", "cmdline", "create_time"]):
        try:
            cmd = [str(a) for a in (p.info.get("cmdline") or [])]
            if not cmd or any(a.startswith("--type=") for a in cmd):
                continue                                  # renderer/gpu… — chỉ tiến trình chính
            udd = next((a[len("--user-data-dir="):] for a in cmd if a.startswith("--user-data-dir=")), "")
            if not udd or os.path.normcase(os.path.realpath(udd.strip('"'))) != target:
                continue
            try:
                conns = p.net_connections(kind="tcp")
            except Exception:
                conns = []
            flag = next((a for a in cmd if a.startswith("--remote-debugging-port=")), "")
            try:
                port = int(flag.split("=", 1)[1]) if flag else 0
            except ValueError:
                port = 0
            if not (port and _cdp_alive(port)):
                port = 0
                for cand in sorted({c.laddr.port for c in conns
                                    if c.status == "LISTEN" and c.laddr and c.laddr.port}):
                    if _cdp_alive(cand):
                        port = cand
                        break
            clients = 0
            if port:
                clients = sum(1 for c in conns if c.status == "ESTABLISHED" and c.laddr
                              and c.laddr.port == port and c.raddr)
            return {"pid": p.pid, "started_at": p.info.get("create_time"),
                    "cdp_port": int(port or 0), "cdp_clients": int(clients)}
        except Exception:
            continue
    return None


def _untracked_busy_reason(profile, holder):
    """Lý do «bận» cho Chromium ngoài sổ ĐANG có người lái (xem _untracked_holder). Không ai lái → None."""
    if not holder or not holder.get("cdp_clients"):
        return None
    mins = _minutes_since(holder.get("started_at"))
    when = f" (mở {mins} phút trước)" if mins is not None else ""
    return {
        "reason": "profile_busy", "by": "manual", "untracked": True,
        "who": None, "mins": mins, "profile": str(profile),
        "cdp_port": int(holder.get("cdp_port") or 0),
        "message_vi": (
            f"Profile «{profile}» đang được mở ở nơi khác trên máy này{when} — một công cụ (vd. Muse của bảng "
            f"việc) đang dùng trình duyệt này. Chờ nó xong hoặc dừng phiên đó rồi thử lại."
        ),
        "detail": f"untracked pid={holder.get('pid')} cdp_port={holder.get('cdp_port')} "
                  f"cdp_clients={holder.get('cdp_clients')}",
    }


def _attach_probe(profile, instances):
    """Phiên SỐNG của profile này có nối CDP vào được không → (cổng, lý_do).

    lý_do: 'ok' | 'no_session' | 'no_port_file' | 'stale_port_file' | 'port_dead'
           | 'port_foreign'. Ba bằng chứng, thiếu một là KHÔNG mời:
      1. còn một instance SỐNG đúng profile này (_process.poll() is None) — file của
         một lượt đã chết không bao giờ được dùng;
      2. DevToolsActivePort được ghi SAU khi phiên đó bắt đầu. force_kill_profile dọn
         file này (_STALE_CDP_FILES trong process_manager.py) nhưng một lần sập cứng
         thì không ai dọn hộ, và file cũ trỏ vào cổng ephemeral đã được cấp lại;
      3. cổng trả lời /json/version NGAY BÂY GIỜ, và — nếu tra được — tiến trình nghe
         cổng đó nằm trong cây tiến trình của chính phiên (chặn nốt ca cổng đã bị cấp
         lại cho browser của profile KHÁC).
    """
    profile = str(profile)
    inst = None
    for i in (instances or []):
        try:
            if str(i.get("profile")) != profile:
                continue
            proc = i.get("_process")
            if proc is not None and proc.poll() is not None:
                continue
            inst = i
            break
        except Exception:
            continue
    if inst is None:
        return 0, "no_session"

    port, mtime = _devtools_active_port(profile)
    if not port:
        return 0, "no_port_file"

    started = _epoch_of(inst.get("started_at"))
    # 60s dung sai: bản ghi được tạo ngay trước khi node chạy, và đồng hồ file có thể
    # lệch chút. Chromium ghi file này SAU đó vài giây nên bình thường mtime > started.
    if mtime is not None and started is not None and mtime < started - 60:
        return 0, "stale_port_file"

    if not _cdp_alive(port):
        return 0, "port_dead"

    owner = _cdp_port_pid(port)
    if owner is not None and inst.get("pid") and not _pid_in_tree(owner, inst.get("pid")):
        return 0, "port_foreign"
    return int(port), "ok"


_ATTACH_WHY_VI = {
    "no_session": "phiên đó vừa kết thúc",
    "no_port_file": "phiên đó không mở cổng gỡ lỗi nên không xem ghép được",
    "stale_port_file": "dấu vết cổng còn lại là của lượt chạy trước (không tin được)",
    "port_dead": "cổng gỡ lỗi của phiên đó không còn trả lời",
    "port_foreign": "cổng đó giờ thuộc về một tiến trình khác — không dám nối",
    "probe_failed": "không dò được phiên đó",
}


def _attach_offer(profile, busy, instances, preview_sessions=None):
    """"Bận" thì XEM phiên đó bằng cách nào — luôn trả dict, không bao giờ ném.

    Hai kiểu nối, cùng một câu trả lời cho người gọi:
      • by='frame'  → đã có preview_server chạy sẵn cho profile này; cứ mở WebSocket
        vào đúng cổng đó là hai khung cùng xem (clients là Set, broadcast tới tất cả)
        — không cần đóng khung kia nữa.
      • by='agent'/'manual' → chạy MỘT preview_server ở chế độ --attach-cdp qua
        POST /api/v1/browser/preview/attach. CHỈ XEM (preview_server.cjs từ chối mọi
        lệnh chuột/phím ở chế độ này).
    """
    by = (busy or {}).get("by")
    if by == "frame":
        port = _resolve_port_for_profile(profile)
        if port:
            return {
                "available": True, "mode": "preview_session", "control": "full",
                "preview_port": port, "ws": "/api/v1/browser/preview/ws/%d" % int(port),
                "message_vi": "Khung kia vẫn đang chiếu — có thể xem chung, không cần đóng nó.",
            }
        return {"available": False, "why": "no_session",
                "message_vi": "Không xem ghép được phiên này (" + _ATTACH_WHY_VI["no_session"] + ")."}

    port, why = _attach_probe(profile, instances)
    if not port and (busy or {}).get("untracked") and (busy or {}).get("cdp_port"):
        port, why = int(busy["cdp_port"]), "ok"
    if not port:
        return {"available": False, "why": why,
                "message_vi": "Không xem ghép được phiên này ("
                              + _ATTACH_WHY_VI.get(why, why) + ")."}
    return {
        "available": True, "mode": "cdp", "control": "view_only",
        "cdp_port": int(port),
        "endpoint": "/api/v1/browser/preview/attach",
        "method": "POST",
        "body": {"profile": str(profile)},
        "message_vi": "Bạn có thể XEM phiên đang chạy ngay tại đây (chỉ xem, không điều khiển).",
    }


def _engine_key_reason(profile):
    """Profile dùng nhân BAS mà chưa có khoá vân tay → không mở được, cần khoá hoặc
    đổi sang ShardX. (Key HẾT HẠN — có key nhưng expired — chỉ lộ lúc launch, do
    preview_server.cjs báo qua message WS 'fatal' reason=engine_expired.)"""
    try:
        if check_launch_blockers(profile) == "BAS_KEY_REQUIRED":
            return {
                "reason": "engine_key", "profile": str(profile),
                "message_vi": (
                    f"Profile «{profile}» dùng nhân Security Browser (BAS) cần khoá "
                    f"vân tay. Nhập khoá trong Cài đặt, hoặc đổi profile sang nhân "
                    f"ShardX (miễn phí, không cần khoá)."
                ),
                "detail": "BAS_KEY_REQUIRED",
            }
    except Exception:
        pass
    return None


def preview_preflight(profile, preview_sessions, instances, in_flight_others: int = 0, holder=None):
    """Lý do KHÔNG mở được (dict) hay None (mở được). Thứ tự: cụ thể nhất trước —
    profile đang bận → thiếu khoá engine → hết RAM. Không nhánh nào được ném.
    `holder`: Chromium ngoài sổ đang giữ hồ sơ (_untracked_holder) — có người lái thì cũng là bận."""
    try:
        busy = (_preview_busy_reason(profile, preview_sessions, instances)
                or _untracked_busy_reason(profile, holder))
        if busy:
            # "Bận" không còn là ngõ cụt: kèm luôn CÁCH XEM phiên đó nếu nối được, để
            # một lần gọi trả đủ hai việc: vì sao không mở được, và bấm gì để xem. Mọi
            # trường cũ (reason/by/who/mins/profile/message_vi/detail) giữ nguyên —
            # nodes.js reasonText() và WorkspaceViewer.js đang đọc chúng.
            try:
                busy["attach"] = _attach_offer(profile, busy, instances, preview_sessions)
            except Exception:
                busy["attach"] = {"available": False, "why": "probe_failed",
                                  "message_vi": _ATTACH_WHY_VI["probe_failed"]}
            if busy["attach"].get("available") and busy.get("message_vi"):
                busy["message_vi"] = (busy["message_vi"] + " "
                                      + busy["attach"].get("message_vi", "")).strip()
            return busy
    except Exception:
        pass
    try:
        eng = _engine_key_reason(profile)
        if eng:
            return eng
    except Exception:
        pass
    try:
        low = _low_memory_reason(_available_ram_mb(), _preview_session_mb(), in_flight_others)
        if low:
            return low
    except Exception:
        pass
    return None


async def _spawn_preview_server(profile, url, extra_args=()):
    """Chạy preview_server.cjs và CHỜ nó thực sự listen — (proc, port, early_output).

    Tách khỏi launch_preview vì nay có HAI lối vào cần đúng bộ kiểm tra này: mở browser
    mới, và XEM GHÉP một phiên đang chạy (--attach-cdp). Ném HTTPException với lý do
    đọc được; không bao giờ trả về một tiến trình đã chết hoặc chưa nghe cổng.
    """
    ext_dir = os.path.dirname(os.path.abspath(__file__))
    preview_path = os.path.join(ext_dir, "preview_server.cjs")
    # Mở MỚI (không phải xem ghép --attach-cdp vào phiên đang chạy): hồ sơ gắn kho lấy proxy trước.
    if "--attach-cdp" not in tuple(extra_args or ()):
        _refresh_kho_proxy(profile)

    # Fail with a reason rather than letting Popen raise a bare FileNotFoundError.
    import shutil as _shutil
    if not _shutil.which("node"):
        raise HTTPException(500, "Node.js is required for browser preview but `node` "
                                 "is not installed. Install Node.js, then try again.")

    # Playwright needs Node 20+. Debian 12 and Ubuntu 22.04 package Node 18, so
    # this passes a plain presence check and then fails inside the preview
    # server with "Playwright requires Node.js 20 or higher" — visible only in
    # its own log, while the page showed a spinner. Say it here instead.
    try:
        _nv = subprocess.run(["node", "-v"], capture_output=True, text=True, timeout=10,
                             **_proc.hidden_kwargs()).stdout
        _major = int(_nv.strip().lstrip("v").split(".")[0])
    except Exception:
        _major = 0
    if 0 < _major < 20:
        raise HTTPException(
            500,
            f"Browser automation needs Node.js 20 or newer; this system has "
            f"v{_major}. On Debian/Ubuntu the distribution package is Node 18, "
            f"so install from NodeSource:\n"
            f"  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -\n"
            f"  apt-get install -y nodejs",
        )

    browser_ext_nm = os.path.join(ext_dir, "node_modules")
    if not os.path.isdir(browser_ext_nm):
        # Install them rather than handing the user a command. 503 with a
        # retry-after tells the page this is a wait, not a dead end.
        started = start_browser_deps_install()
        if started.get("status") == "error":
            raise HTTPException(500, started["message"])
        raise HTTPException(
            503,
            "Installing browser automation dependencies (a few minutes — it also "
            "downloads browser binaries). This page will keep retrying.",
            headers={"Retry-After": "20", "X-TubeCLI-Installing": "deps"},
        )

    # Bằng chứng cho lần chết sắp tới, lấy TRƯỚC khi mở: RAM còn bao nhiêu và nhân
    # đã giết ai vì hết RAM bao nhiêu lần. Sau khi trình duyệt bị giết thì cả hai con
    # số đều đã "lành lại", không còn nói lên điều gì.
    _ram_start = _available_ram_mb()
    _oom_start = _oom_kill_counter()

    # Find available port
    import socket
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("", 0))
    port = sock.getsockname()[1]
    sock.close()

    # Build environment and NODE_PATH
    env = os.environ.copy()
    existing = env.get("NODE_PATH", "")
    # os.pathsep, not ";". On Linux a semicolon is an ordinary character, so
    # "a;b" was read as one directory named "a;b", NODE_PATH resolved to
    # nothing, and preview_server.cjs died on require('minimist') before it
    # ever listened — which is why the preview WebSocket had nothing to
    # connect to and the page sat on "Initializing browser...".
    env["NODE_PATH"] = browser_ext_nm + (os.pathsep + existing if existing else "")

    from .profile_manager import PROFILES_DIR
    cmd = ["node", preview_path, "--profile", profile or "default",
           "--url", url, "--port", str(port),
           "--profiles-dir", PROFILES_DIR]
    cmd.extend(str(a) for a in (extra_args or ()))
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        cwd=ext_dir, encoding="utf-8", errors="replace",
        env=env,
    )
    
    import threading
    from collections import deque
    # Keep the first lines around. When node dies on startup its reason is the
    # only useful thing on screen, and it used to scroll past into the server
    # log while the API cheerfully reported success.
    early_output = deque(maxlen=40)

    def log_proc_output(p, name):
        try:
            for line in p.stdout:
                early_output.append(line.rstrip())
                print(f"[PreviewServer][{name}] {line.rstrip()}", flush=True)
        except Exception as e:
            print(f"[PreviewServer][{name}] Error reading stdout: {e}", flush=True)
        finally:
            try: p.stdout.close()
            except: pass

    t = threading.Thread(target=log_proc_output, args=(proc, profile), daemon=True)
    t.start()
    threading.Thread(target=_watch_preview_death,
                     args=(proc, profile, _ram_start, _oom_start),
                     daemon=True, name=f"preview-death-{profile}").start()

    # Do not claim "launched" until the preview server is actually listening.
    # Returning immediately meant a node process that died on startup still
    # produced a success response, and the page then opened a WebSocket to a
    # port with nothing behind it and waited on "Initializing browser..."
    # forever with no error anywhere.
    import socket as _socket
    deadline = time.time() + 25
    listening = False
    while time.time() < deadline:
        if proc.poll() is not None:
            await asyncio.sleep(0.2)      # let the reader thread drain
            detail = "\n".join(list(early_output)[-15:]) or "(no output)"
            # Chết vì hết RAM thì nói ĐÚNG là hết RAM: "node exited with code -9"
            # không giúp được ai, mà đó lại là ca hay gặp nhất trên máy nhỏ.
            _oom = _oom_death_reason(profile, max_age_sec=60)
            if _oom is None and proc.returncode == -9:
                _oom = {"message_vi": "Hệ điều hành đã tắt trình duyệt ngay khi mở vì máy "
                                      "hết RAM. Đóng bớt trình duyệt đang mở hoặc nâng RAM.",
                        "detail": f"exit_code={proc.returncode}"}
            if _oom:
                raise HTTPException(500, _oom["message_vi"] + "\n" + _oom.get("detail", ""))
            raise HTTPException(
                500,
                f"Browser preview failed to start (node exited with code "
                f"{proc.returncode}).\n{detail}",
            )
        with _socket.socket(_socket.AF_INET, _socket.SOCK_STREAM) as s:
            s.settimeout(0.5)
            if s.connect_ex(("127.0.0.1", port)) == 0:
                listening = True
                break
        await asyncio.sleep(0.4)

    if not listening:
        try:
            proc.terminate()
        except Exception:
            pass
        detail = "\n".join(list(early_output)[-15:]) or "(no output)"
        raise HTTPException(
            500,
            f"Browser preview did not start listening on port {port} within 25s.\n{detail}",
        )
    return proc, port, early_output


@router.post("/preview/launch")
async def launch_preview(request: Request):
    """Launch a browser for preview/element picking."""
    body = await request.json()
    profile = body.get("profile", "")
    # KHÔNG ép google.com nữa: mở là DÙNG LẠI tab của phiên trước. Truyền rỗng
    # xuống preview_server → nó để about:blank rồi tự khôi phục tab cũ; browser
    # MỚI (chưa có tab thật nào) thì preview_server mặc định google.com. Ép URL ở
    # đây sẽ luôn đè lên tab người dùng đang làm dở — đúng cái cần bỏ.
    url = (body.get("url") or "").strip()

    # force (mặc định): mở lại luôn được — dọn sạch phiên cũ của CHÍNH profile này
    # rồi chạy. Trước đây gặp phiên cũ là ném 400 "already running", trong khi phiên
    # đó thường đã chết từ lần restart trước và chỉ còn lại khoá.
    force = bool(body.get("force", True))

    # Hồ sơ rỗng hay không có thật: TỪ CHỐI. _spawn_preview_server dùng
    # `profile or "default"`, nên một tên rỗng lặng lẽ đẻ ra hồ sơ "default" —
    # trình duyệt vô danh, không vân tay, không proxy, và bỏ qua đúng bước tạo hồ
    # sơ (bước kéo nhân trình duyệt về). Trả 200 + ok:false để cloud hiện câu này
    # ngay, giống mọi lý do preflight khác.
    from .profile_manager import PROFILES_DIR as _PD
    if not profile or not os.path.isdir(os.path.join(_PD, str(profile))):
        return {
            "ok": False, "reason": "no_profile", "profile": profile,
            "message_vi": ("Chưa có hồ sơ trình duyệt nào để mở. Tạo một hồ sơ trước — "
                           "bước tạo hồ sơ cũng là bước tải nhân trình duyệt về máy chủ."),
        }

    async with _launching_lock:
        # PREFLIGHT — chạy TRƯỚC force-kill: nếu profile đang có phiên SỐNG (agent
        # hoặc khung khác trên canvas) thì BÁO chứ không giết; nếu RAM/engine chặn
        # thì từ chối luôn, khỏi spawn node rồi đóng câm. Force-kill bên dưới chỉ để
        # dọn phiên ĐÃ CHẾT / khoá mồ côi của chính profile này.
        from .process_manager import browser_process_manager as _bpm
        try:
            # Đọc thẳng _instances (kèm _agent_id/_process) thay vì thêm method mới
            # ở process_manager.py: bản vá nóng chỉ ship routes.py, method mới sẽ
            # KHÔNG có trên VPS → AttributeError. Cùng tiến trình nên đọc trực tiếp
            # dưới lock của nó là an toàn.
            with _bpm._instances_lock:
                _instances_snapshot = list(_bpm._instances.values())
        except Exception:
            _instances_snapshot = []
        # RAM mà các launch khác đang bay sẽ sớm chiếm — để browser thứ 2/3 bị từ
        # chối có lý do thay vì cùng OOM (hàng đợi đầy đủ là việc của G1).
        _in_flight = sum(1 for p in _launching_profiles if p != profile)
        try:
            _holder = await asyncio.to_thread(_untracked_holder, profile)
        except Exception:
            _holder = None
        _pf = preview_preflight(profile, _preview_processes, _instances_snapshot,
                                in_flight_others=_in_flight, holder=_holder)
        if _pf is not None:
            # HTTP 200 + {ok:false,...}: cloud hiện message_vi NGAY, không mở WebSocket.
            preview_logger.info("preflight từ chối %s: %s", profile, _pf.get("reason"))
            return {"ok": False, **_pf}

        if _is_launching(profile) or is_profile_running(profile):
            if not force:
                raise HTTPException(400, f"Profile '{profile}' is already running or opening.")
            from .process_manager import force_kill_profile, browser_process_manager
            try:
                browser_process_manager.stop_by_profile(profile)
            except Exception:
                pass
            for sid, info in list(_preview_processes.items()):
                if info.get("profile") == profile:
                    _preview_processes.pop(sid, None)
            await asyncio.to_thread(force_kill_profile, profile)
            _launching_profiles.pop(profile, None)
        elif force and _holder:
            # Chromium ngoài sổ mà KHÔNG ai lái (có người lái thì preflight đã báo bận ở trên) = bỏ hoang:
            # dọn rồi mở. Linux vốn được browser_manager gặt qua SingletonLock; Windows thì không (khoá là
            # mutex có tên) → trước đây mở hỏng ×3.
            from .process_manager import force_kill_profile
            _fk = await asyncio.to_thread(force_kill_profile, profile)
            preview_logger.warning("dọn trình duyệt bỏ hoang giữ hồ sơ %s (pid %s) trước khi mở: %s",
                                   profile, _holder.get("pid"), (_fk.get("killed") or [])[:6])
        import time as _time

        _launching_profiles[profile] = _time.time()

    try:
        proc, port, early_output = await _spawn_preview_server(profile, url)

        session_id = f"preview_{int(time.time())}"
        # started_at + opened_by: để preflight của LẦN mở sau biết profile này đang
        # mở ở "một khung khác trên canvas (mở N phút trước)" thay vì báo chung chung.
        _preview_processes[session_id] = {
            "proc": proc, "port": port, "profile": profile,
            "started_at": time.time(),
            "opened_by": (body.get("opened_by") or "canvas"),
            # Giữ deque stdout để /preview/last-error gom nhật ký THẬT vào detail nếu
            # browser chết SAU khi đã listen (crash sau launch-success là ca hay gặp).
            "early_output": early_output,
        }
        return {"status": "launched", "session_id": session_id, "port": port}
    finally:
        async with _launching_lock:
            _launching_profiles.pop(profile, None)


@router.post("/preview/attach")
async def attach_preview(request: Request):
    """XEM GHÉP (chỉ xem) một phiên ĐANG chạy — không mở browser mới, KHÔNG giết gì.

    _attach_offer đã hứa endpoint này nhưng trước đây chưa ai xây, nên khung canvas
    dò được cổng CDP của agent mà không có đường bật. Ở đây: dò lại cổng bằng đúng
    bộ kiểm của _attach_probe (phiên sống + DevToolsActivePort mới + /json/version
    trả lời + cổng thuộc cây tiến trình phiên), rồi chạy MỘT preview_server chế độ
    --attach-cdp nối vào cổng đó. Trả {port} để client mở WebSocket xem.

    KHÔNG force-kill, KHÔNG preflight-launch: browser này là của agent, ta chỉ ghé
    xem. preview_server.cjs ở attachMode từ chối mọi lệnh chuột/phím (chỉ xem)."""
    body = await request.json()
    profile = str(body.get("profile", "") or "")
    if not profile:
        raise HTTPException(400, "profile required")

    from .process_manager import browser_process_manager as _bpm
    try:
        with _bpm._instances_lock:
            _snap = list(_bpm._instances.values())
    except Exception:
        _snap = []
    cdp_port, why = _attach_probe(profile, _snap)
    if not cdp_port and why == "no_session":
        try:
            _h = await asyncio.to_thread(_untracked_holder, profile)
        except Exception:
            _h = None
        if _h and _h.get("cdp_port"):
            cdp_port, why = int(_h["cdp_port"]), "ok"
    if not cdp_port:
        return {"ok": False, "why": why,
                "message_vi": "Không xem ghép được phiên này ("
                              + _ATTACH_WHY_VI.get(why, why) + ")."}

    # Đã có preview_server attach còn sống cho profile này → DÙNG LẠI, đừng bật trùng
    # (nhiều người cùng xem một phiên chỉ cần một attach; ws broadcast tới mọi client).
    for sid, info in list(_preview_processes.items()):
        if info.get("profile") == profile and info.get("attach"):
            _p = info.get("proc")
            if _p is not None and _p.poll() is None:
                return {"status": "attached", "session_id": sid,
                        "port": info["port"], "mode": "cdp", "reused": True}

    proc, port, early_output = await _spawn_preview_server(
        profile, "", extra_args=["--attach-cdp", str(cdp_port)])
    session_id = f"attach_{int(time.time())}"
    _preview_processes[session_id] = {
        "proc": proc, "port": port, "profile": profile,
        "started_at": time.time(),
        "opened_by": (body.get("opened_by") or "canvas"),
        "attach": True, "cdp_port": int(cdp_port),
        "early_output": early_output,
    }
    return {"status": "attached", "session_id": session_id, "port": port, "mode": "cdp"}


@router.post("/preview/stop")
async def stop_preview(request: Request):
    body = await request.json()
    session_id = body.get("session_id", "")
    info = _preview_processes.pop(session_id, None)
    if info is None:
        # Mã phiên thật là preview_<thời điểm>, nhưng Flow trước 6/10/2026 gửi preview_<cổng> (cả ■, ✕, đổi
        # hồ sơ) → luôn not_found, phiên sống tiếp. Không khớp mã thì tìm theo cổng: trường `port`, hoặc
        # số trong preview_<cổng> (cổng ≤ 5 chữ số, mốc thời gian 10 chữ số nên không lẫn).
        port = body.get("port")
        if port in (None, ""):
            m = re.fullmatch(r"preview_(\d{2,5})", str(session_id or ""))
            port = m.group(1) if m else None
        if port not in (None, ""):
            for sid, inf in list(_preview_processes.items()):
                if str(inf.get("port")) == str(port):
                    info = _preview_processes.pop(sid, None)
                    break
    if info:
        if info.get("profile") and not info.get("attach"):
            await asyncio.to_thread(_close_local_first, info["profile"])   # trình duyệt gốc: đóng êm trước khi giết cây
        try:
            # Kill process tree on Windows/Linux
            import platform
            proc = info["proc"]
            if platform.system() == "Windows":
                subprocess.run(
                    ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                    capture_output=True, timeout=5
                )
            else:
                # SIGTERM rồi phải KIỂM lại. Ta vừa xoá phiên khỏi _preview_processes,
                # nên nếu node không chết thì không còn ai theo dõi nó nữa, mà Chromium
                # con của nó vẫn giữ user-data-dir của profile — lần mở sau chết vì
                # SingletonLock và cổng preview thì bị chiếm tới lúc restart. Một
                # preview_server cũ (máy vá nóng lệch phiên bản) bắt SIGTERM mà không
                # thoát là đúng cảnh đó. Xin không được thì lấy bằng vũ lực.
                proc.terminate()
                try:
                    await asyncio.to_thread(proc.wait, 3)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
        except Exception:
            pass
        prof = info.get("profile")
        if prof:
            await asyncio.to_thread(_close_external_if_ours, prof)
        return {"status": "stopped"}
    return {"status": "not_found"}

# ── GIẢI PHÓNG RAM: dọn trình duyệt không còn ai dùng ────────────────────────
# Máy cấu hình thấp hay rơi vào cảnh này: khung live view báo "quá lâu không nhận
# được hình", người dùng nhìn đồng hồ RAM thấy đầy mà không biết ai đang giữ. Thủ
# phạm quen mặt, không cái nào có người thật đứng sau:
#   - Chromium của lượt agent ĐÃ XONG nhưng launcher chết trước khi kịp dọn;
#   - node preview + Chromium từ TRƯỚC lần restart TubeCLI (sổ trong RAM rỗng lại,
#     nên /stop không nhìn thấy chúng nữa);
#   - live view mà tab canvas đã đóng nhưng pagehide không kịp gọi /preview/stop;
#   - phiên của chính khung vừa hết giờ chờ hình (treo, không hình).
#
# Ranh giới KHÔNG được vượt: phiên agent ĐANG chạy và live view ĐANG có người xem
# là của người khác — chỉ LIỆT KÊ, không giết. Dừng chúng vẫn là quyết định của
# người, qua nút dừng từng phiên như trước. "Không biết có ai xem không" (bản
# preview_server cũ chưa báo viewers) cũng xếp vào cột GIỮ.

ABANDONED_VIEW_MIN = 10     # live view không ai xem quá bấy nhiêu phút → bỏ hoang
_RECLAIM_REASON_VI = {
    "own_stalled":    "khung này vừa chờ hình quá lâu",
    "finished_run":   "lượt agent đã xong mà trình duyệt chưa đóng",
    "dead_preview":   "máy chủ xem trực tiếp đã chết, trình duyệt còn lại",
    "abandoned_view": "live view không còn ai xem",
    "orphan":         "không thuộc phiên nào (còn lại từ trước lần khởi động lại)",
}


def _profile_of_cmdline(cmdline, profiles_dir) -> Optional[str]:
    """Tên hồ sơ mà dòng lệnh này đang mở, hay None.

    Hai hình dạng. Chromium/open.js mang ĐƯỜNG DẪN hồ sơ
    (--user-data-dir=…/browser_profiles/tuan3); preview_server.cjs chỉ mang TÊN
    (--profile tuan3 --profiles-dir …). Biên thư mục như _owns_profile bên
    process_manager: "…/tuan5" không được khớp "…/tuan50", kẻo dọn hồ sơ này giết
    nhầm hồ sơ kia.
    """
    if not cmdline:
        return None
    args = [str(a) for a in cmdline]
    base = os.path.normcase(os.path.abspath(str(profiles_dir)))
    for a in args:
        n = os.path.normcase(a)
        idx = n.find(base)
        if idx == -1:
            continue
        rest = a[idx + len(base):]
        if not rest or rest[0] not in ("/", "\\"):
            continue
        name = re.split(r"[\\/\"']", rest[1:], 1)[0].strip()
        if name:
            return name
    if any(a.endswith("preview_server.cjs") for a in args):
        for i, a in enumerate(args[:-1]):
            if a == "--profile" and args[i + 1] and not args[i + 1].startswith("--"):
                return args[i + 1]
    return None


def _browser_groups(profiles_dir) -> Dict[str, dict]:
    """Sự thật từ hệ điều hành: hồ sơ → {pids, rss_mb, names} cho MỌI tiến trình đang
    mở một hồ sơ trong profiles_dir, kể cả mồ côi không nằm trong sổ nào. rss cộng
    dồn nên hơi cao (trang dùng chung đếm nhiều lần) — là ước lượng, nói "~"."""
    groups: Dict[str, dict] = {}
    try:
        import psutil
    except Exception:
        return groups
    me = os.getpid()
    protected = {me}
    try:
        protected |= {p.pid for p in psutil.Process(me).parents()}
    except Exception:
        pass
    for proc in psutil.process_iter(["pid", "name", "cmdline"]):
        try:
            if proc.pid in protected:
                continue
            prof = _profile_of_cmdline(proc.info.get("cmdline"), profiles_dir)
            if not prof:
                continue
            rss = 0
            try:
                rss = int(proc.memory_info().rss // (1024 * 1024))
            except Exception:
                pass
            g = groups.setdefault(prof, {"pids": [], "rss_mb": 0, "names": set()})
            g["pids"].append(proc.pid)
            g["rss_mb"] += rss
            g["names"].add(str(proc.info.get("name") or ""))
        except Exception:
            continue
    for g in groups.values():
        g["names"] = sorted(n for n in g["names"] if n)
    return groups


def _preview_viewers(port, timeout=1.0) -> Optional[dict]:
    """{viewers, idle_since} từ /status của preview_server, hay None. None nghĩa là
    KHÔNG BIẾT (bản cũ chưa có trường này, hoặc không trả lời) — không biết thì giữ."""
    try:
        import urllib.request
        with urllib.request.urlopen(f"http://127.0.0.1:{int(port)}/status", timeout=timeout) as r:
            d = json.loads(r.read().decode("utf-8", "replace"))
        if not isinstance(d, dict) or "viewers" not in d:
            return None
        return {"viewers": int(d.get("viewers") or 0), "idle_since": d.get("idle_since")}
    except Exception:
        return None


def plan_memory_reclaim(own_profile, preview_sessions, instances, groups,
                        viewers_probe=None, launching=None, now=None) -> dict:
    """Chia mọi trình duyệt trên máy thành hai cột: DỌN ĐƯỢC và PHẢI GIỮ.

    Thuần: mọi thứ đi qua tham số để kiểm được mà không cần tiến trình thật.
    `own_profile` là hồ sơ của KHUNG ĐANG GỌI — phiên của chính nó vừa hết giờ chờ
    hình nên được dọn; phiên của khung khác thì không.
    """
    now = time.time() if now is None else now
    own = str(own_profile or "")
    protected: Dict[str, dict] = {}
    reclaim: Dict[str, dict] = {}
    finished: Dict[str, str] = {}
    dead_preview = set()

    # 1) Sổ agent: chạy thật → giữ; đã xong / launcher chết → gợi ý lý do.
    for inst in (instances or []):
        try:
            prof = str(inst.get("profile") or "")
            if not prof:
                continue
            proc = inst.get("_process")
            alive = proc is not None and proc.poll() is None and inst.get("status") == "running"
            if alive:
                protected.setdefault(prof, {
                    "profile": prof, "why": "agent_running",
                    "who": inst.get("_agent_id"),
                    "mins": _minutes_since(inst.get("started_at")),
                })
            else:
                finished.setdefault(prof, str(inst.get("status") or "done"))
        except Exception:
            continue

    # 2) Sổ live view.
    for _sid, info in list((preview_sessions or {}).items()):
        try:
            prof = str(info.get("profile") or "")
            if not prof or prof in protected:
                continue
            proc = info.get("proc")
            if proc is not None and proc.poll() is not None:
                dead_preview.add(prof)
                continue
            mins = _minutes_since(info.get("started_at"))
            if prof == own:
                reclaim[prof] = {"reason": "own_stalled", "mins": mins}
                continue
            probe = None
            if viewers_probe and info.get("port"):
                probe = viewers_probe(info.get("port"))
            idle_min = None
            if probe and probe.get("viewers") == 0 and probe.get("idle_since"):
                try:
                    idle_min = int((now - float(probe["idle_since"]) / 1000.0) / 60)
                except Exception:
                    idle_min = None
            if idle_min is not None and idle_min >= ABANDONED_VIEW_MIN:
                reclaim[prof] = {"reason": "abandoned_view", "mins": mins, "idle_mins": idle_min}
            else:
                protected[prof] = {
                    "profile": prof, "why": "live_view", "mins": mins,
                    "opened_by": info.get("opened_by"),
                    "viewers": (probe or {}).get("viewers"),
                }
        except Exception:
            continue

    # 3) Đang mở dở → giữ: đừng giết cái vừa được bấm Mở ở khung khác.
    for prof in (launching or []):
        prof = str(prof)
        if prof and prof not in protected:
            protected[prof] = {"profile": prof, "why": "launching"}
            reclaim.pop(prof, None)

    # 4) Sự thật từ hệ điều hành: tiến trình nào không thuộc cột GIỮ là dọn được.
    out = []
    for prof, g in (groups or {}).items():
        if prof in protected:
            protected[prof]["pids"] = list(g.get("pids") or [])
            protected[prof]["rss_mb"] = int(g.get("rss_mb") or 0)
            continue
        item = dict(reclaim.get(prof) or {})
        if not item.get("reason"):
            item["reason"] = ("finished_run" if prof in finished
                              else "dead_preview" if prof in dead_preview
                              else "orphan")
        item.update({"profile": prof, "pids": list(g.get("pids") or []),
                     "rss_mb": int(g.get("rss_mb") or 0),
                     "names": list(g.get("names") or [])})
        item["why_vi"] = _RECLAIM_REASON_VI.get(item["reason"], item["reason"])
        out.append(item)
    # Trong sổ nhưng hệ điều hành không còn tiến trình nào: chỉ còn rác sổ — vẫn
    # đưa vào để dọn sổ (0 MB), xếp cuối.
    for prof, item in reclaim.items():
        if not any(o["profile"] == prof for o in out):
            out.append({**item, "profile": prof, "pids": [], "rss_mb": 0, "names": [],
                        "why_vi": _RECLAIM_REASON_VI.get(item.get("reason"), "")})
    out.sort(key=lambda x: (-int(x.get("rss_mb") or 0), x["profile"]))
    return {"reclaim": out,
            "protected": sorted(protected.values(), key=lambda x: x["profile"])}


def _kill_pids(pids, wait=3.0) -> dict:
    """Giết một danh sách pid: con trước, cha sau (giết cha trước thì Chromium con
    thành mồ côi và vẫn giữ khoá); xin trước, ép sau. Không bao giờ giết TubeCLI."""
    rep = {"killed": [], "errors": []}
    try:
        import psutil
    except Exception as e:
        rep["errors"].append(f"psutil không dùng được: {e}")
        return rep
    me = os.getpid()
    protected = {me}
    try:
        protected |= {p.pid for p in psutil.Process(me).parents()}
    except Exception:
        pass
    procs = []
    for pid in (pids or []):
        try:
            procs.append(psutil.Process(int(pid)))
        except Exception:
            continue
    ordered, seen = [], set()
    for p in procs:
        try:
            kids = p.children(recursive=True)
        except Exception:
            kids = []
        for q in kids + [p]:
            if q.pid not in seen and q.pid not in protected:
                seen.add(q.pid)
                ordered.append(q)
    for q in ordered:
        try:
            rep["killed"].append(q.pid)
            q.terminate()
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
        except Exception as e:
            rep["errors"].append(str(e))
    try:
        _gone, alive = psutil.wait_procs(ordered, timeout=wait)
        for q in alive:
            try:
                q.kill()
            except Exception:
                pass
        if alive:
            psutil.wait_procs(alive, timeout=1.5)
    except Exception:
        pass
    return rep


def reclaim_browser_memory(own_profile=None, dry_run=False) -> dict:
    """Dọn mọi trình duyệt không còn ai dùng, đo RAM trước/sau, kể lại đã làm gì."""
    from .profile_manager import PROFILES_DIR
    from .process_manager import browser_process_manager as _bpm, force_kill_profile
    ram_before = _available_ram_mb()
    try:
        with _bpm._instances_lock:
            snapshot = list(_bpm._instances.values())
    except Exception:
        snapshot = []
    groups = _browser_groups(PROFILES_DIR)
    plan = plan_memory_reclaim(
        own_profile, _preview_processes, snapshot, groups,
        viewers_probe=_preview_viewers,
        launching=[p for p in list(_launching_profiles) if _is_launching(p)],
    )
    reclaimable_mb = sum(int(x.get("rss_mb") or 0) for x in plan["reclaim"])
    base = {"ok": True, "dry_run": bool(dry_run), "ram_before": ram_before,
            "reclaim": plan["reclaim"], "protected": plan["protected"],
            "reclaimable_mb": reclaimable_mb}
    if dry_run:
        return base

    done = []
    for item in plan["reclaim"]:
        prof = item["profile"]
        entry = {"profile": prof, "reason": item["reason"], "why_vi": item.get("why_vi"),
                 "rss_mb": item.get("rss_mb"), "killed": [], "locks_removed": 0, "errors": []}
        try:
            stop_preview_for_profile(prof)      # node preview trong sổ + gỡ khỏi sổ
        except Exception as e:
            entry["errors"].append(f"stop_preview: {e}")
        try:
            _bpm.stop_by_profile(prof)          # bản ghi agent có launcher chết → đóng sổ
        except Exception:
            pass
        rep = _kill_pids(item.get("pids") or [])
        entry["killed"] = list(rep["killed"])
        entry["errors"].extend(rep["errors"])
        try:
            fk = force_kill_profile(prof)       # phần còn sót + gỡ khoá Singleton
            for k in fk.get("killed", []):
                if k.get("pid") not in entry["killed"]:
                    entry["killed"].append(k.get("pid"))
            entry["locks_removed"] = len(fk.get("locks_removed", []))
            entry["errors"].extend(fk.get("errors", []))
        except Exception as e:
            entry["errors"].append(f"force_kill: {e}")
        done.append(entry)

    time.sleep(0.8)                              # nhân trả RAM không tức thì
    ram_after = _available_ram_mb()
    freed = None
    if ram_after is not None and ram_before is not None:
        freed = max(0, int(ram_after) - int(ram_before))
    n = len(done)
    if n == 0:
        k = len(plan["protected"])
        msg = "Không có trình duyệt bỏ hoang nào để dọn."
        if k:
            msg += f" {k} phiên đang có người dùng — dừng bớt một phiên để lấy lại RAM."
    else:
        msg = f"Đã đóng {n} trình duyệt không còn ai dùng"
        msg += f", trả lại {freed} MB." if freed is not None else "."
    preview_logger.info("free-memory own=%s dọn=%s giữ=%s ram %s→%s",
                        own_profile, [d["profile"] for d in done],
                        [p["profile"] for p in plan["protected"]], ram_before, ram_after)
    return {**base, "done": done, "ram_after": ram_after, "freed_mb": freed, "message_vi": msg}


class FreeMemoryRequest(BaseModel):
    profile: Optional[str] = None
    dry_run: bool = False


@router.post("/free-memory")
async def api_free_memory(req: FreeMemoryRequest, request: Request):
    """Dọn trình duyệt không còn ai dùng rồi báo RAM lấy lại được. dry_run=true chỉ
    liệt kê (cloud dùng để ghi số lên nút). `profile` = hồ sơ của KHUNG ĐANG GỌI —
    vừa hết giờ chờ hình — phiên của chính nó được dọn, của khung khác thì không.

    Owner-only: giết tiến trình trên máy chủ không phải việc của khách.
    """
    if getattr(getattr(request, "state", None), "guest_scope", None) is not None:
        raise HTTPException(403, "Chỉ chủ máy mới được dọn trình duyệt trên máy chủ")
    return await asyncio.to_thread(reclaim_browser_memory, req.profile, req.dry_run)


from fastapi import WebSocket, WebSocketDisconnect

# Lệnh WS người LẠ được gửi xuống preview (browser.remote). Danh sách CHO PHÉP: chuột,
# phím, cuộn, tab, điều hướng http/https — không soi phần tử, không chọn phần tử.
_PUBLIC_WS_TYPES = {"set_visible", "mouse", "scroll", "keyboard", "get_selection", "navigate",
                    "new_tab", "switch_tab", "close_tab", "get_tabs", "nav", "file_cancel", "ping"}


def _public_url_ok(url) -> bool:
    import ipaddress
    from urllib.parse import urlsplit
    s = str(url or "").strip()
    if not s or s == "about:blank":
        return True
    try:
        u = urlsplit(s)
    except ValueError:
        return False
    if u.scheme not in ("http", "https") or u.username or u.password or not u.hostname:
        return False
    h = u.hostname.strip("[]").rstrip(".").lower()
    try:
        ip = ipaddress.ip_address(h)
        return ip.is_global and not ip.is_multicast
    except ValueError:
        pass
    return "." in h and not re.search(r"(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|localdomain)$", h)


def _public_ws_message_ok(text: str) -> bool:
    try:
        msg = json.loads(text) or {}
    except Exception:
        return False
    t = msg.get("type")
    if t not in _PUBLIC_WS_TYPES:
        return False
    if t in ("navigate", "new_tab"):
        return _public_url_ok(msg.get("url"))
    if t == "keyboard" and msg.get("action") == "press" and _is_clipboard_key(msg.get("key")):
        return False   # chép/dán của người lạ đi clipboard CỦA HỌ, không chạm clipboard máy chủ
    return True


def _is_clipboard_key(key) -> bool:
    """Ctrl/Meta + C/V/X/Insert, Shift + Insert/Delete, phím Copy/Paste/Cut — cùng luật với
    isClipboardShortcut trong preview_server.cjs (lớp chặn thứ hai)."""
    parts = [p.strip().lower() for p in str(key or "").split("+") if p.strip()]
    if not parts:
        return False
    base, mods = parts[-1], set(parts[:-1])
    if base in ("copy", "paste", "cut"):
        return True
    if mods & {"control", "meta", "controlormeta"} and base in ("c", "v", "x", "insert"):
        return True
    return "shift" in mods and base in ("insert", "delete")


@router.websocket("/preview/ws/{port}")
async def ws_preview_proxy(websocket: WebSocket, port: int):
    """Proxy WebSocket connection to the local preview server.

    Checked here because HTTP middleware never runs for a WebSocket: Starlette
    dispatches the "websocket" scope past every @app.middleware("http"),
    including the login gate. Without this, the route proxies raw traffic to any
    localhost port a caller names, with no credential at all.
    """
    from tubecli.core.ws_auth import reject_unless_allowed

    # GUEST (workspace chia sẻ): opt-in per-endpoint. Cho qua NẾU cookie guest hợp lệ
    # VÀ port này thuộc profile ∈ scope. Không phải guest → owner check như thường.
    # FAIL-CLOSED: lỗi → coi như không phải guest. (browser_scripts WS KHÔNG có nhánh
    # này nên guest luôn bị từ chối ở đó — đúng ý G1 chỉ browser.)
    guest_ok = False
    guest_view_only = False
    guest_public = False
    guest_cookie = ""
    guest_bearer = False   # khách công khai mang token trong subprotocol (không cookie)
    try:
        from tubecli.core import auth
        _bearer = auth.ws_guest_bearer(websocket.headers)
        _gscope = auth.public_bearer_scope(_bearer) if _bearer else None
        if _gscope:
            guest_cookie, guest_bearer = _bearer, True
        else:
            guest_cookie = websocket.cookies.get(auth.GUEST_COOKIE) or ""
            _gscope = auth.guest_scope_for(guest_cookie)
        if _gscope:
            _prof = _resolve_profile_for_port(port)
            guest_ok = bool(_prof) and _prof in set(str(x) for x in (_gscope.get("profiles") or []))
            # Người LẠ (browser.remote): chỉ preview CÔ LẬP MẠNG — preview trần của chủ
            # (mở trên canvas) nói chuyện được với 127.0.0.1 = dashboard của chủ.
            guest_public = bool(_gscope.get("public"))
            if guest_public:
                guest_ok = guest_ok and port_is_isolated(port)
            # Share Chỉ-xem: vẫn stream màn hình, nhưng MỌI input (chuột/phím/
            # điều hướng/tab) bị chặn ngay tại proxy — whitelist vài loại
            # telemetry vô hại, loại lạ rơi mặc định (fail-closed).
            guest_view_only = guest_ok and str(_gscope.get("access") or "control") == "view"
    except Exception:
        guest_ok = False
        guest_view_only = False

    if guest_ok:
        from tubecli.core.ws_auth import origin_ok
        from tubecli.core.origin_guard import public_guest_origin_ok
        # Khách công khai: nhận thêm Origin tubecli.app / cloud.tubecreate.com chủ đã duyệt.
        _og = origin_ok(websocket) or (guest_bearer and public_guest_origin_ok(websocket.headers.get("origin") or ""))
        if not _og:
            await websocket.close(code=1008, reason="cross_origin")
            return
    if not guest_ok and not await reject_unless_allowed(websocket):
        return
    # Trình duyệt đã chào subprotocol thì server PHẢI chọn đúng một cái, không thì nó tự
    # huỷ kết nối — trả nhãn tubecli.guest, không bao giờ trả lại token.
    await websocket.accept(subprotocol=auth.GUEST_WS_PROTOCOL if guest_bearer else None)
    preview_logger.info(f"[WS Proxy] Client connected, proxying to localhost:{port}")
    
    local_ws = None
    try:
        import aiohttp
        session = aiohttp.ClientSession()
        
        # Retry connection to local preview server up to 20 times (10 seconds)
        retries = 20
        for attempt in range(retries):
            try:
                # 127.0.0.1 rather than "localhost", to match the address the
                # preview server is checked on and to avoid an IPv6-first lookup
                # against an IPv4-only listener.
                local_ws = await session.ws_connect(f"http://127.0.0.1:{port}", timeout=5)
                break
            except (aiohttp.ClientConnectorError, aiohttp.WSServerHandshakeError) as e:
                if attempt == retries - 1:
                    preview_logger.error(
                        f"[WS Proxy] Failed to connect to 127.0.0.1:{port} after "
                        f"{retries} attempts: {type(e).__name__}: {e}")
                    try:
                        await websocket.close(code=1011, reason=str(e)[:120])
                    except Exception:
                        pass
                    raise e
                await asyncio.sleep(0.5)
                
        preview_logger.info(f"[WS Proxy] Connected to local preview server on port {port}")
        
        async def forward_to_local():
            """Client → Local preview server"""
            try:
                while True:
                    # receive() rather than receive_text(): the client may send
                    # binary one day, and receive_text() raises on anything else.
                    event = await websocket.receive()
                    if event.get("type") == "websocket.disconnect":
                        break
                    if event.get("text") is not None:
                        if guest_public and not _public_ws_message_ok(event["text"]):
                            continue
                        if guest_view_only:
                            try:
                                _mt = (json.loads(event["text"]) or {}).get("type")
                            except Exception:
                                _mt = None
                            if _mt not in ("set_visible", "get_tabs", "get_selection", "ping"):
                                continue
                        await local_ws.send_str(event["text"])
                    elif event.get("bytes") is not None:
                        if guest_view_only or guest_public:
                            continue   # bytes từ client = upload — Chỉ-xem/khách công khai đi HTTP có trần
                        await local_ws.send_bytes(event["bytes"])
            except (WebSocketDisconnect, Exception):
                pass

        async def forward_to_client():
            """Local preview server → Client"""
            try:
                async for msg in local_ws:
                    if msg.type == aiohttp.WSMsgType.TEXT:
                        await websocket.send_text(msg.data)
                    elif msg.type == aiohttp.WSMsgType.BINARY:
                        # Screen frames travel as raw bytes. This branch did not
                        # exist, so binary frames matched nothing and were
                        # dropped in silence: the socket stayed up, JSON status
                        # messages still arrived, and the canvas stayed black.
                        # A relay has to carry every frame type its endpoints
                        # use, not just the one it was written for.
                        await websocket.send_bytes(msg.data)
                    elif msg.type in (aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR):
                        break
            except Exception:
                pass
        
        async def heartbeat():
            """Keep connection alive through reverse proxies"""
            try:
                while True:
                    await asyncio.sleep(15)
                    try:
                        await local_ws.ping()
                    except Exception:
                        break
            except asyncio.CancelledError:
                pass
        
        async def guest_expiry():
            """Khách: token hết hạn / bị thu → CẮT socket đang mở. Trước 28/9 WS chỉ được
            kiểm lúc bắt tay nên người đã bị thu quyền vẫn điều khiển tiếp tới khi tự đóng."""
            if not guest_ok:
                await asyncio.Event().wait()
            from tubecli.core import auth as _auth
            while True:
                await asyncio.sleep(5)
                if not _auth.guest_scope_for(guest_cookie):
                    try:
                        await websocket.close(code=4001, reason="guest_expired")
                    except Exception:
                        pass
                    return

        done, pending = await asyncio.wait(
            [asyncio.create_task(forward_to_local()),
             asyncio.create_task(forward_to_client()),
             asyncio.create_task(heartbeat()),
             asyncio.create_task(guest_expiry())],
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
        # Preview tắt (dừng phiên / hết giờ / sập) thì forward_to_client xong TRƯỚC và
        # guest_expiry bị huỷ theo — không ai gửi khung đóng, socket phía khách treo qua
        # tunnel, trang không biết phiên đã hết (e2e 28/9). Đóng tường minh, kèm lý do.
        _code, _reason = 1000, "preview_closed"
        if guest_ok:
            try:
                if not auth.guest_scope_for(guest_cookie):
                    _code, _reason = 4001, "guest_expired"
            except Exception:
                pass
        try:
            await websocket.close(code=_code, reason=_reason)
        except Exception:
            pass
    except ImportError:
        preview_logger.error("[WS Proxy] aiohttp not installed.")
        try:
            await websocket.close(code=1011, reason="aiohttp not installed on server")
        except Exception:
            pass
    except Exception as e:
        preview_logger.error(f"[WS Proxy] Error: {e}")
        try:
            await websocket.close(code=1011, reason=str(e)[:120])
        except Exception:
            pass
    finally:
        if local_ws:
            await local_ws.close()
            await session.close()

@router.get("/preview/screenshot/{port}")
async def proxy_screenshot(port: int):
    """Proxy screenshot from local preview server for remote access."""
    import asyncio
    detail = "Preview server unavailable"
    try:
        import requests as _requests
        # 127.0.0.1, not "localhost": in a container localhost can resolve to ::1
        # first while the node server listens on IPv4 only, and the connection is
        # then refused for a server that is running perfectly well.
        resp = await asyncio.to_thread(
            _requests.get, f"http://127.0.0.1:{port}/screenshot", timeout=10
        )
        if resp.status_code == 200:
            from fastapi.responses import Response
            return Response(content=resp.content, media_type="image/jpeg")
        # Pass the preview server's own words through. A bare "unavailable" said
        # nothing about a browser that failed to start inside it.
        body = (resp.text or "")[:300]
        detail = f"Preview server returned {resp.status_code}: {body}" if body else \
                 f"Preview server returned {resp.status_code}"
        preview_logger.error(f"[Screenshot Proxy] {detail}")
    except Exception as e:
        detail = f"Could not reach preview server on port {port}: {e}"
        preview_logger.error(f"[Screenshot Proxy] {detail}")
    raise HTTPException(502, detail)


@router.get("/preview/last-error")
async def api_preview_last_error(profile: str = "", request: Request = None):
    """Lý do THẬT khiến preview của <profile> chết TRƯỚC khi hiện được hình.

    preview_server.cjs ghi <profile>/preview_last_error.json {reason,message,detail,at}
    ngay trước khi thoát khi CHƯA everReady (và xoá khi một phiên đã xem được hình). Cloud
    gọi đường này khi WebSocket đóng CÂM — khung 'fatal' qua WS có thể mất do timing (WS
    chưa connect lúc server phát) — để nói ĐÚNG lý do thay vì đoán "hết RAM".

    Trả {reason, message_vi, detail, at} nếu file MỚI (~2 phút), ngược lại {} (không có
    lỗi gần đây / file cũ không liên quan lần đóng này).

    Owner-only: KHÁCH (workspace chia sẻ) KHÔNG được đọc nhật ký lỗi máy chủ.
    """
    # Khách (request.state.guest_scope != None) không được xem log lỗi máy chủ.
    if request is not None and getattr(getattr(request, "state", None), "guest_scope", None) is not None:
        raise HTTPException(403, "Chỉ chủ máy mới xem được nhật ký lỗi preview")

    prof = str(profile or "").strip()
    if not prof:
        return {}

    # Bị giết bằng SIGKILL thì preview_server.cjs KHÔNG kịp ghi file lý do — đó
    # chính là ca "hết RAM", và cũng chính là ca người dùng chỉ nhận được chuỗi lỗi
    # thô của thư viện HTTP. Hỏi sổ tử trước: nó do Python ghi nên luôn còn.
    _oom = _oom_death_reason(prof)
    if _oom:
        tail = _preview_tail_for_profile(prof)
        if tail:
            _oom["detail"] = (_oom.get("detail", "") + "\n\n--- nhật ký preview (mới nhất) ---\n" + tail).strip()
        return _oom

    from .profile_manager import PROFILES_DIR
    err_path = os.path.join(PROFILES_DIR, prof, "preview_last_error.json")
    # Chống path traversal: realpath của file PHẢI nằm trong PROFILES_DIR (chặn "../").
    try:
        base = os.path.realpath(PROFILES_DIR)
        real = os.path.realpath(err_path)
        if os.path.commonpath([base, real]) != base:
            return {}
    except Exception:
        return {}
    if not os.path.isfile(err_path):
        return {}

    # Chỉ trả nếu file MỚI. Cửa sổ ~2 phút (nới hơn con số 60s trong spec) để bù độ trễ
    # launch (tới 25s) + thời điểm cloud gọi sau khi WS đóng; file cũ hơn là của lần
    # hỏng xa trước, KHÔNG liên quan lần đóng này nên coi như không có.
    try:
        if (time.time() - os.path.getmtime(err_path)) > 120:
            return {}
    except Exception:
        return {}
    try:
        with open(err_path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}

    reason = data.get("reason") or "browser_crashed"
    message = data.get("message") or ""
    detail = data.get("detail") or ""
    at = data.get("at") or ""

    # Gom vài dòng stdout CUỐI của tiến trình node preview (nếu phiên còn trong sổ) để
    # "xem nhật ký" có nội dung thật chứ không rỗng.
    tail = _preview_tail_for_profile(prof)
    if tail:
        detail = (detail + "\n\n--- nhật ký preview (mới nhất) ---\n" + tail) if detail else tail

    return {"reason": reason, "message_vi": message, "detail": detail, "at": at}


@router.post("/preview/control/{port}/{action:path}")
async def proxy_preview_control(port: int, action: str, request: Request):
    """Forward a control command to the preview server running on this machine.

    The viewer used to POST to http://localhost:<port>/navigate straight from the
    page. That only works when the browser and the preview server are the same
    machine — from any remote dashboard, and from a container where only 5295 is
    published, it is ERR_CONNECTION_REFUSED. Everything goes through the API now,
    which is on the machine that owns the port.
    """
    import asyncio
    # "read": trả CHỮ của trang đang mở (browser_read của agent trong Nhóm). Đây là
    # đường DUY NHẤT ra khỏi preview server cho nội dung trang, và nó nằm sau cùng một
    # cửa như mọi control khác: server.py::_guest_allowed KHÔNG mở /preview/control/*
    # cho guest (deny mặc định), nên chỉ CHỦ (admin token) — và group_actions gọi
    # in-process — mới tới được đây. Người gọi không tự chọn được cổng nào khác:
    # browser_read lấy port từ sổ tiến trình của chính server (_resolve_port_for_profile).
    allowed = {"navigate", "pick/start", "pick/stop", "back", "forward", "reload",
               "click", "type", "scroll", "read"}
    if action not in allowed:
        raise HTTPException(400, f"Unknown preview action '{action}'")
    try:
        body = await request.json()
    except Exception:
        body = {}
    try:
        import requests as _requests
        resp = await asyncio.to_thread(
            _requests.post, f"http://127.0.0.1:{port}/{action}", json=body, timeout=30
        )
        try:
            return resp.json()
        except Exception:
            return {"status": "ok" if resp.status_code < 400 else "error",
                    "code": resp.status_code, "body": (resp.text or "")[:300]}
    except Exception as e:
        preview_logger.error(f"[Preview Control] {action} -> {e}")
        raise HTTPException(502, f"Preview server did not accept '{action}': {e}")


# ── Khách CÔNG KHAI (skill browser.remote) tải file lên ────────────────────────
# Chỉ từ máy CỦA HỌ (bytes gửi lên) — đường chọn file trên máy chủ (upload-local,
# set-input, attach-file, drive-attach) đã bị gate chặn hẳn. Thêm trần: ≤5 file, mỗi file
# ≤25 MB, chỉ ảnh/video/PDF; file nằm trong temp_uploads/pub<port>_* để dọn khi hết phiên.
# Chủ máy tự dùng (upload="owner") được trần rộng hơn — xem OWNER_UPLOAD_*.
PUBLIC_UPLOAD_MAX_FILES = 5
PUBLIC_UPLOAD_MAX_BYTES = 25 * 1024 * 1024
PUBLIC_UPLOAD_EXTS = {
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".heic", ".heif", ".avif",
    ".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".pdf",
}


def _public_scope(request) -> Optional[dict]:
    sc = getattr(getattr(request, "state", None), "guest_scope", None)
    return sc if isinstance(sc, dict) and sc.get("public") else None


def _public_name_ok(name: str) -> bool:
    n = os.path.basename(str(name or ""))
    return bool(n) and os.path.splitext(n)[1].lower() in PUBLIC_UPLOAD_EXTS


# Người xem CHÍNH LÀ chủ máy (máy tự so mã người gọi lúc mở phiên — core/public_browser):
# upload="owner" → mọi loại file (vd. video đăng YouTube), nhiều + lớn hơn, đi đường chia
# mảnh. Người lạ vẫn trần cũ. Chừa ≥1 GB đĩa trống: file lớn không được làm đầy máy.
OWNER_UPLOAD_MAX_FILES = 20
OWNER_UPLOAD_MAX_BYTES = 8 * 1024 ** 3
OWNER_UPLOAD_MIN_FREE = 1024 ** 3


def _public_upload_limits(request) -> Optional[dict]:
    """Trần tải lên của khách công khai; None = không phải khách công khai (luật cũ)."""
    sc = _public_scope(request)
    if sc is None:
        return None
    if str(sc.get("upload") or "") == "owner":
        return {"files": OWNER_UPLOAD_MAX_FILES, "bytes": OWNER_UPLOAD_MAX_BYTES, "exts": None,
                "chunks": 4000, "owner": True}
    return {"files": PUBLIC_UPLOAD_MAX_FILES, "bytes": PUBLIC_UPLOAD_MAX_BYTES, "exts": PUBLIC_UPLOAD_EXTS,
            "chunks": 50, "owner": False}


def _limit_name_ok(lim: dict, name) -> bool:
    n = os.path.basename(str(name or ""))
    if not n or n in (".", ".."):
        return False
    return lim["exts"] is None or os.path.splitext(n)[1].lower() in lim["exts"]


def _limit_name_error(lim: dict) -> HTTPException:
    return HTTPException(400 if lim["owner"] else 415,
                         "Tên file không hợp lệ." if lim["owner"] else "Chỉ nhận ảnh, video hoặc PDF.")


def _limit_size_error(lim: dict) -> HTTPException:
    b = lim["bytes"]
    return HTTPException(413, f"Mỗi file tối đa {b // 1024 ** 3} GB." if b >= 1024 ** 3
                         else f"Mỗi file tối đa {b // (1024 * 1024)} MB.")


def _owner_disk_check(lim: Optional[dict], incoming: int = 0) -> None:
    if not lim or not lim["owner"]:
        return
    import shutil
    try:
        free = shutil.disk_usage(_upload_temp_dir()).free
    except Exception:
        return
    if free - incoming < OWNER_UPLOAD_MIN_FREE:
        raise HTTPException(507, "Ổ đĩa máy chủ sắp đầy — không nhận thêm file.")


def public_upload_prefix(port: int) -> str:
    return f"pub{int(port)}_"


def _node_upload_error(response) -> HTTPException:
    """Lỗi từ /upload-files của preview. 4xx = không còn hộp chọn file nào đang mở (đã đóng,
    trang đã chuyển) → 409 kèm câu dễ hiểu. KHÔNG trả 502 cho trường hợp này: qua tunnel,
    Cloudflare thay mọi 502 của máy bằng trang lỗi HTML không có header CORS, nên trang Town
    chỉ thấy «Failed to fetch» (thử bằng trình duyệt thật 28/9)."""
    if 400 <= response.status_code < 500:
        return HTTPException(409, "Không có hộp chọn file nào đang mở — bấm lại nút tải lên trên trang rồi chọn file.")
    return HTTPException(502, f"Node preview server returned {response.status_code}: {response.text}")


@router.post("/preview/upload/{port}")
async def api_preview_upload_files(request: Request, port: int, files: List[UploadFile] = File(...)):
    """Upload files for the file chooser dialog of browser at port."""
    import uuid
    import shutil
    import requests

    ext_dir = os.path.dirname(os.path.abspath(__file__))
    temp_dir = os.path.join(ext_dir, "data", "temp_uploads")
    os.makedirs(temp_dir, exist_ok=True)

    lim = _public_upload_limits(request)
    public = lim is not None
    if public:
        if len(files) > lim["files"]:
            raise HTTPException(400, f"Tối đa {lim['files']} file mỗi lần.")
        if any(not _limit_name_ok(lim, f.filename) for f in files):
            raise _limit_name_error(lim)
        _owner_disk_check(lim)

    # Create unique directory for this upload batch
    upload_id = (public_upload_prefix(port) if public else "") + str(uuid.uuid4())
    batch_dir = os.path.join(temp_dir, upload_id)
    os.makedirs(batch_dir, exist_ok=True)

    file_paths = []
    try:
        for file in files:
            safe_filename = os.path.basename(file.filename)
            dest_path = os.path.join(batch_dir, safe_filename)

            written = 0
            with open(dest_path, "wb") as buffer:
                while chunk := await file.read(1024 * 1024):
                    written += len(chunk)
                    if public and written > lim["bytes"]:
                        raise _limit_size_error(lim)
                    buffer.write(chunk)
            file_paths.append(dest_path)
            
        node_url = f"http://localhost:{port}/upload-files"
        response = await asyncio.to_thread(
            requests.post,
            node_url,
            json={"filePaths": file_paths},
            timeout=300
        )
        
        if response.status_code == 200:
            return response.json()
        else:
            raise _node_upload_error(response)
    except Exception as e:
        if os.path.exists(batch_dir):
            try:
                shutil.rmtree(batch_dir)
            except Exception:
                pass
        if isinstance(e, HTTPException):
            raise e
        raise HTTPException(500, f"File upload failed: {str(e)}")


# ── Chunked upload (file lớn) ────────────────────────────────────────────────
# Domain tunnel đi qua Cloudflare edge giới hạn 100MB/request. Video dài vượt mức
# này → 413 ở edge (client thấy CORS/ERR_FAILED). Chia file thành chunk < 100MB,
# gửi từng phần rồi ghép lại ở server. Mỗi request nhỏ nên lọt edge.
def _upload_temp_dir():
    ext_dir = os.path.dirname(os.path.abspath(__file__))
    d = os.path.join(ext_dir, "data", "temp_uploads")
    os.makedirs(d, exist_ok=True)
    return d


def _safe_upload_id(s: str) -> str:
    import re
    return re.sub(r"[^A-Za-z0-9_-]", "", str(s or ""))[:64]


@router.post("/preview/upload-chunk/{port}")
async def api_preview_upload_chunk(
    request: Request,
    port: int,
    upload_id: str = Form(...),
    file_name: str = Form(...),
    chunk_index: int = Form(...),
    chunk: UploadFile = File(...),
):
    """Nhận một mảnh của file lớn. Lưu thành <upload_id>/<file>.partNNNNNN."""
    uid = _safe_upload_id(upload_id)
    if not uid:
        raise HTTPException(400, "upload_id không hợp lệ")
    lim = _public_upload_limits(request)
    public = lim is not None
    if public:
        if not _limit_name_ok(lim, file_name):
            raise _limit_name_error(lim)
        if int(chunk_index) < 0 or int(chunk_index) > lim["chunks"]:
            raise HTTPException(400, "chunk_index không hợp lệ")
        uid = public_upload_prefix(port) + uid     # khách không chọn được thư mục ngoài vùng của mình
        _owner_disk_check(lim, int(request.headers.get("content-length") or 0))
    batch_dir = os.path.join(_upload_temp_dir(), uid)
    os.makedirs(batch_dir, exist_ok=True)
    safe_name = os.path.basename(file_name)
    part_path = os.path.join(batch_dir, f"{safe_name}.part{int(chunk_index):06d}")
    already = 0
    if public:
        already = sum(os.path.getsize(os.path.join(batch_dir, x)) for x in os.listdir(batch_dir)
                      if x.startswith(safe_name + ".part") and x != os.path.basename(part_path))
    try:
        written = 0
        with open(part_path, "wb") as buffer:
            while data := await chunk.read(1024 * 1024):
                written += len(data)
                if public and already + written > lim["bytes"]:
                    raise _limit_size_error(lim)
                buffer.write(data)
    except HTTPException:
        try:
            os.remove(part_path)
        except Exception:
            pass
        raise
    except Exception as e:
        raise HTTPException(500, f"Lưu chunk lỗi: {e}")
    return {"ok": True, "chunk": int(chunk_index)}


class UploadFinalizeRequest(BaseModel):
    upload_id: str
    files: List[Dict[str, Any]]   # [{name, total_chunks}]


@router.post("/preview/upload-finalize/{port}")
async def api_preview_upload_finalize(request: Request, port: int, req: UploadFinalizeRequest):
    """Ghép các chunk thành file hoàn chỉnh rồi gắn vào filechooser đang chờ."""
    import shutil
    import requests

    uid = _safe_upload_id(req.upload_id)
    lim = _public_upload_limits(request)
    if lim is not None:
        if len(req.files) > lim["files"]:
            raise HTTPException(400, f"Tối đa {lim['files']} file mỗi lần.")
        if any(not _limit_name_ok(lim, f.get("name", "")) for f in req.files):
            raise _limit_name_error(lim)
        uid = public_upload_prefix(port) + uid
    batch_dir = os.path.join(_upload_temp_dir(), uid)
    if not uid or not os.path.isdir(batch_dir):
        raise HTTPException(400, "Phiên upload không tồn tại")

    def _assemble(safe_name: str, total: int) -> str:
        # Chạy trong luồng phụ: ghép vài GB (video của chủ) ngay trong vòng sự kiện là đứng
        # cả server tới lúc ghép xong.
        final_path = os.path.join(batch_dir, safe_name)
        with open(final_path, "wb") as out:
            for i in range(total):
                part_path = os.path.join(batch_dir, f"{safe_name}.part{i:06d}")
                if not os.path.exists(part_path):
                    raise HTTPException(400, f"Thiếu mảnh {i} của {safe_name}")
                with open(part_path, "rb") as p:
                    while data := p.read(1024 * 1024):
                        out.write(data)
                try:
                    os.remove(part_path)
                except Exception:
                    pass
        return final_path

    file_paths = []
    try:
        for f in req.files:
            safe_name = os.path.basename(str(f.get("name", "")))
            total = int(f.get("total_chunks", 0))
            if not safe_name or total <= 0 or (lim is not None and total > lim["chunks"] + 1):
                raise HTTPException(400, "Thông tin file không hợp lệ")
            file_paths.append(await asyncio.to_thread(_assemble, safe_name, total))

        node_url = f"http://localhost:{port}/upload-files"
        response = await asyncio.to_thread(
            requests.post, node_url, json={"filePaths": file_paths}, timeout=600
        )
        if response.status_code == 200:
            return response.json()
        raise _node_upload_error(response)
    except Exception as e:
        try:
            shutil.rmtree(batch_dir)
        except Exception:
            pass
        if isinstance(e, HTTPException):
            raise e
        raise HTTPException(500, f"Finalize upload lỗi: {e}")


class UploadLocalRequest(BaseModel):
    paths: List[str]


@router.post("/preview/upload-local/{port}")
async def api_preview_upload_local(port: int, req: UploadLocalRequest):
    """Gắn file CÓ SẴN trên VPS vào filechooser đang chờ — KHÔNG upload lại.

    Dùng cho: chọn file từ File Manager (file sẵn trên máy chủ), hoặc file vừa tải
    từ Google Drive về VPS. Nhanh vì bỏ qua bước tải file từ máy người dùng lên."""
    import requests
    paths = []
    for p in (req.paths or []):
        ap = os.path.abspath(os.path.expanduser(str(p)))
        if not os.path.isfile(ap):
            raise HTTPException(400, f"File không tồn tại trên VPS: {p}")
        paths.append(ap)
    if not paths:
        raise HTTPException(400, "Chưa chọn file")
    try:
        node_url = f"http://localhost:{port}/upload-files"
        response = await asyncio.to_thread(
            requests.post, node_url, json={"filePaths": paths}, timeout=600
        )
        if response.status_code == 200:
            return response.json()
        raise HTTPException(502, f"Node preview server returned {response.status_code}: {response.text}")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, f"Gắn file từ VPS lỗi: {e}")


class SetInputRequest(BaseModel):
    paths: List[str]
    selector: Optional[str] = None


@router.post("/preview/set-input/{port}")
async def api_preview_set_input(port: int, req: SetInputRequest):
    """Gắn file VPS thẳng vào ô <input type=file> của trang đang mở.

    Khác /preview/upload-local: đường kia đòi filechooser đang chờ, tức là đòi một
    người vừa bấm nút tải lên. Agent chạy theo lịch không có ai bấm hộ. KHÔNG mở cho
    guest (không nằm trong allowlist ở server.py, deny mặc định) — path tuỳ ý ở đây
    cũng là exfil như upload-local.
    """
    import requests
    paths = []
    for p in (req.paths or []):
        ap = os.path.abspath(os.path.expanduser(str(p)))
        if not os.path.isfile(ap):
            raise HTTPException(400, f"File không tồn tại trên VPS: {p}")
        paths.append(ap)
    if not paths:
        raise HTTPException(400, "Chưa chọn file")
    payload = {"filePaths": paths}
    if req.selector:
        payload["selector"] = str(req.selector)[:200]
    try:
        response = await asyncio.to_thread(
            requests.post, f"http://localhost:{port}/set-input-files", json=payload, timeout=300
        )
    except Exception as e:
        raise HTTPException(500, f"Gắn file vào input lỗi: {e}")
    if response.status_code == 200:
        return response.json()
    if response.status_code == 404:
        raise HTTPException(404, "Trang đang mở không có ô chọn file nào khớp")
    raise HTTPException(502, f"Node preview server returned {response.status_code}: {response.text}")


class AttachFileRequest(BaseModel):
    profile: str
    path: str


@router.post("/preview/attach-file")
async def api_preview_attach_file(req: AttachFileRequest, request: Request):
    """Gắn MỘT file VPS (∈ folder/file được chia sẻ) vào filechooser browser của PROFILE.

    GUEST kéo file trong Nhóm lên browser để DÙNG. Client chỉ gửi {profile, path}; server
    tự tìm port đang chạy của profile (client KHÔNG chỉ định port) + canonical hoá path
    GIỐNG file-manager route rồi feed realpath cho Playwright. Enforce chính ở _guest_allowed
    (profile∈scope + path∈folders/files); đây là lớp 2 defense-in-depth. File đã trên VPS →
    không staging, không exfil (file sharee vốn được phép đọc, nay đưa vào chính browser họ).
    """
    import requests as _rq
    from tubecli.core import auth

    prof = str(req.profile or "")
    raw = req.path or ""
    safe = auth._canon_fs(raw)

    gscope = getattr(getattr(request, "state", None), "guest_scope", None)
    if gscope is not None:
        if prof not in set(str(x) for x in (gscope.get("profiles") or [])):
            raise HTTPException(403, {"code": "guest_profile_out_of_scope",
                                      "message": "Profile outside the shared scope."})
        folders = gscope.get("folders") or []
        files = gscope.get("files") or []
        if not (auth.path_in_folders(raw, folders) or auth.path_is_shared_file(raw, files)):
            raise HTTPException(403, {"code": "guest_out_of_scope",
                                      "message": "File outside the shared scope."})

    if not os.path.isfile(safe):
        raise HTTPException(404, "File không tồn tại")
    port = _resolve_port_for_profile(prof)
    if not port:
        raise HTTPException(409, "Browser của profile này chưa mở")

    try:
        node_url = f"http://localhost:{port}/upload-files"
        response = await asyncio.to_thread(_rq.post, node_url, json={"filePaths": [safe]}, timeout=600)
        if response.status_code != 200:
            raise HTTPException(502, f"Node preview server returned {response.status_code}: {response.text[:200]}")
        return {"status": "attached", "name": os.path.basename(safe)}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, f"Gắn file vào browser lỗi: {e}")


class DriveAttachRequest(BaseModel):
    file_id: str
    cred_id: Optional[str] = None


@router.post("/preview/drive-attach/{port}")
async def api_preview_drive_attach(port: int, req: DriveAttachRequest, request: Request):
    """Tải MỘT file Google Drive rồi GẮN thẳng vào filechooser của browser ở {port}.

    Đường AN TOÀN cho GUEST (workspace chia sẻ): guest CHỈ gửi file_id + cred_id, KHÔNG
    gửi path nào — server tự đặt thư mục staging CỐ ĐỊNH. Thay cho luồng download+upload-
    local (upload-local nhận abs path tuỳ ý = exfil, KHÔNG mở cho guest). Enforce chính ở
    _guest_allowed; đây là lớp 2 (defense-in-depth) + dùng được cho cả chủ.
    """
    import requests as _rq
    import uuid as _uuid
    from tubecli.config import DATA_DIR
    from tubecli.extensions.file_manager.drive import _svc, _download_to_spool

    gscope = getattr(getattr(request, "state", None), "guest_scope", None)
    if gscope is not None:
        prof = _resolve_profile_for_port(port)
        if not prof or prof not in set(str(x) for x in (gscope.get("profiles") or [])):
            raise HTTPException(403, {"code": "guest_port_out_of_scope",
                                       "message": "Port outside the shared scope."})
        # HAI mô hình chia sẻ Drive, chấp nhận cả hai:
        #  (1) cả TÀI KHOẢN — chủ bật quyền Drive của File Manager cho nhóm;
        #  (2) một KHU VỰC   — chủ kéo một thư mục Drive ra bàn, người nhận chỉ
        #      đi lại trong đó (kiểm bằng drive.is_within, leo parents).
        # Trước đây chỉ có (1); ai được chia sẻ theo (2) thì chọn được file mà
        # gắn vào ô upload lại bị chặn ngay tại đây.
        fm = gscope.get("file_manager") or {}
        cid = "" if req.cred_id is None else str(req.cred_id)
        by_account = bool(fm.get("drive")) and (
            req.cred_id is None or cid in set(str(x) for x in (fm.get("drive_cred_ids") or [])))
        by_area = False
        if not by_account:
            roots = [str(x.get("folder_id")) for x in (gscope.get("drive_folders") or [])
                     if isinstance(x, dict) and str(x.get("cred_id") or "") == cid and x.get("folder_id")]
            if roots:
                try:
                    from tubecli.extensions.file_manager.drive import is_within
                    by_area = is_within(req.cred_id, str(req.file_id or ""), roots)
                except Exception:
                    by_area = False   # không kiểm được thì KHÔNG cho (fail-closed)
        if not (by_account or by_area):
            raise HTTPException(403, {"code": "guest_out_of_scope",
                                       "message": "That file is outside the area shared with you."})

    def work():
        svc, _email = _svc(req.cred_id)
        spool, name, _mime = _download_to_spool(svc, req.file_id)
        ws = str((gscope or {}).get("workspace") or "direct")
        stage = os.path.join(str(DATA_DIR), "guest_drive", ws, _uuid.uuid4().hex)
        os.makedirs(stage, exist_ok=True)
        dest = os.path.join(stage, os.path.basename(name) or "file")
        try:
            with open(dest, "wb") as f:
                while True:
                    chunk = spool.read(1024 * 1024)
                    if not chunk:
                        break
                    f.write(chunk)
        finally:
            spool.close()
        return dest, name

    try:
        dest, name = await asyncio.to_thread(work)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(502, f"Tải file từ Drive lỗi: {e}")

    # KHÔNG xoá staging ngay: Playwright setFiles đọc file lúc trang SUBMIT (sau này),
    # xoá sớm sẽ hỏng upload. Dọn theo workspace khi revoke/hết hạn (auth.revoke...).
    try:
        node_url = f"http://localhost:{port}/upload-files"
        response = await asyncio.to_thread(_rq.post, node_url, json={"filePaths": [dest]}, timeout=600)
        if response.status_code != 200:
            raise HTTPException(502, f"Node preview server returned {response.status_code}: {response.text[:200]}")
        return {"status": "attached", "name": os.path.basename(dest)}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, f"Gắn file Drive vào browser lỗi: {e}")


# ── Kho proxy ───────────────────────────────────────────────────────────────
# Vì sao có nhóm route này: hồ sơ chỉ giữ MỘT chuỗi proxy, và bulk_set_proxy đặt
# CÙNG một proxy cho nhiều hồ sơ. Kho cho phép gán theo nguồn ("một proxy từ Kho
# VN") và phát đều, thay vì gõ tay từng địa chỉ.
#
# Mọi route ghi đều là POST: route GET không mang Origin nên origin_guard cho qua,
# và một trang bất kỳ có thể gọi được — cùng luật với các extension khác trong repo.

class KhoRequest(BaseModel):
    name: str = ""
    new_name: str = ""
    note: str = ""
    delete_proxies: bool = False


class ProxyImportRequest(BaseModel):
    kho: str = ""
    text: str = ""
    expiry_date: str = ""
    note: str = ""


class ProxyEditRequest(BaseModel):
    id: str = ""
    ids: List[str] = []
    kho: Optional[str] = None
    expiry_date: Optional[str] = None
    note: Optional[str] = None
    proxy_str: Optional[str] = None


class ProxyTestRequest(BaseModel):
    id: str = ""
    proxy_str: str = ""


class ProxyAssignRequest(BaseModel):
    profiles: List[str] = []
    kho: str = ""
    rotate_minutes: int = 0


@router.get("/proxy-pool")
async def api_proxy_pool(kho: str = "", include_expired: bool = True):
    """Kho và proxy trong kho. Kèm `blocker` cho từng proxy: engine hiện tại có
    chạy được nó không, và nếu không thì vì sao — biết trước còn hơn mở trình
    duyệt xong mới thấy mọi trang chết."""
    from . import proxy_pool as pool
    return {
        "success": True,
        "khos": pool.list_khos(),
        "proxies": pool.list_proxies(kho or None, include_expired),
        "relay_note": "PROXY_SOCKS5_AUTH_UNSUPPORTED chỉ chặn khi KHÔNG qua relay",
    }


@router.post("/proxy-pool/kho/create")
async def api_kho_create(req: KhoRequest):
    from . import proxy_pool as pool
    return pool.create_kho(req.name, req.note)


@router.post("/proxy-pool/kho/rename")
async def api_kho_rename(req: KhoRequest):
    from . import proxy_pool as pool
    return pool.rename_kho(req.name, req.new_name)


@router.post("/proxy-pool/kho/delete")
async def api_kho_delete(req: KhoRequest):
    from . import proxy_pool as pool
    return pool.delete_kho(req.name, req.delete_proxies)


@router.post("/proxy-pool/import")
async def api_proxy_import(req: ProxyImportRequest):
    """Dán nhiều dòng, mỗi dòng một proxy. Trả về NGUYÊN VĂN các dòng không đọc
    được: báo "3 dòng lỗi" mà không nói dòng nào thì người dùng phải tự dò."""
    from . import proxy_pool as pool
    return pool.add_proxies(req.kho, req.text, req.expiry_date, req.note)


@router.post("/proxy-pool/update")
async def api_proxy_update(req: ProxyEditRequest):
    from . import proxy_pool as pool
    fields = {k: v for k, v in
              (("kho", req.kho), ("expiry_date", req.expiry_date),
               ("note", req.note), ("proxy_str", req.proxy_str))
              if v is not None}
    return pool.update_proxy(req.id, **fields)


@router.post("/proxy-pool/delete")
async def api_proxy_delete(req: ProxyEditRequest):
    from . import proxy_pool as pool
    ids = req.ids or ([req.id] if req.id else [])
    return pool.remove_proxies(ids)


@router.post("/proxy-pool/test")
async def api_proxy_test(req: ProxyTestRequest):
    """Đi thật qua proxy để lấy IP công khai. Chạy trong luồng riêng: requests là
    đồng bộ và một proxy chết ngốn trọn 15 giây timeout của event loop."""
    from . import proxy_pool as pool
    raw = req.proxy_str
    if not raw and req.id:
        for p in pool.list_proxies():
            if p.get("id") == req.id:
                raw = p.get("proxy_str", "")
                break
    if not raw:
        raise HTTPException(400, "Thiếu proxy để kiểm tra")
    result = await asyncio.to_thread(pool.test_proxy, raw)
    if req.id:
        pool.record_test(req.id, result)
    return result


@router.post("/proxy-pool/assign")
async def api_proxy_assign(req: ProxyAssignRequest):
    """Phát proxy từ kho cho các hồ sơ, chia ĐỀU.

    Ghi thêm proxy_kho và proxy_rotate_minutes lên hồ sơ để lần mở sau còn biết
    proxy này đến từ kho nào — không có nó thì không xoay vòng được, vì xoay cần
    biết lấy cái kế tiếp ở đâu."""
    from . import proxy_pool as pool
    names = [n for n in (req.profiles or []) if n]
    if not names:
        raise HTTPException(400, "Chưa chọn hồ sơ nào")
    picks = pool.distribute(req.kho or None, len(names))
    if not any(picks):
        return {"success": False, "error": f"Kho '{req.kho}' không có proxy dùng được"}
    assigned = []
    for name, proxy in zip(names, picks):
        if not proxy:
            continue
        # proxy_assigned_at: mốc để refresh_profile_proxy biết proxy này đã dùng bao lâu (26/10/2026).
        update_profile(name, proxy=proxy, proxy_kho=req.kho,
                       proxy_rotate_minutes=pool.clamp_rotate(req.rotate_minutes),
                       proxy_assigned_at=int(time.time()))
        assigned.append({"profile": name, "proxy": proxy})
    return {"success": True, "assigned": assigned, "count": len(assigned)}


@router.get("/proxy-pool/relays")
async def api_proxy_relays():
    """Relay nào đang chạy, đang dùng upstream nào, đã xoay mấy lần.

    Mật khẩu bị che ở tầng dưới (proxy_relay._mask) chứ không ở đây — che tại
    nơi phát sinh thì mọi đường ra đều an toàn."""
    from .proxy_relay import manager
    return {"success": True, "relays": manager.status()}
