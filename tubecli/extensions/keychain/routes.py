"""HTTP cho Keychain — CRUD + import + gán vào profile.

Bí mật (mật khẩu/khôi phục/2FA) CHỈ rời két qua GET .../{id}?reveal=1, và route
đó dành cho CHỦ sửa. Không route nào trả bí mật trong danh sách. Cả prefix này
KHÔNG có trong allowlist của _guest_allowed (deny-default), nên người được chia
sẻ bàn làm việc không chạm được — đúng ý: két là tài khoản riêng của chủ.
"""
import io
import logging
from typing import Optional, List, Dict, Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

logger = logging.getLogger("KeychainRoutes")

router = APIRouter(prefix="/api/v1/keychain", tags=["keychain"])

# store gán khi extension bật (on_enable) — tránh khởi tạo lúc import.
_store = None


def _svc():
    if _store is None:
        raise HTTPException(503, "Keychain chưa sẵn sàng")
    return _store


def set_store(store):
    global _store
    _store = store


class AccountIn(BaseModel):
    platform: str = "generic"
    label: Optional[str] = ""
    username: Optional[str] = ""
    secret: Optional[str] = None
    recovery: Optional[str] = None
    totp: Optional[str] = None
    notes: Optional[str] = ""
    status: Optional[str] = None
    profiles: Optional[List[str]] = None
    group: Optional[str] = None
    proxy: Optional[str] = None


class StatusIn(BaseModel):
    status: str


class GroupIn(BaseModel):
    name: str


@router.post("/groups")
async def add_group(req: GroupIn):
    try:
        name = _svc().add_group(req.name)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"status": "ok", "group": name, "groups": _svc().groups()}


@router.post("/groups/delete")
async def delete_group(req: GroupIn):
    """Xoá nhóm (POST + thân: tên nhóm có dấu cách / chữ Việt). Tài khoản trong nhóm được GIỮ, về «chưa có nhóm»."""
    try:
        out = _svc().delete_group(req.name)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"status": "ok", **out, "groups": _svc().groups()}


@router.get("/accounts")
async def list_accounts(platform: str = "", status: str = "", group: Optional[str] = None):
    from .store import FEATURES
    return {"accounts": _svc().list(platform or "", status or "", group),
            "counts": _svc().counts(), "groups": _svc().groups(), "features": FEATURES}


# ── kênh / page / TikTok ↔ tài khoản ↔ phone (7/12/2026, channels.py) ──────────
@router.get("/channels")
async def list_channels(q: str = "", limit: int = 500):
    """Mỗi tài khoản Google / TikTok / Facebook: kênh (Video Manager, phone), phone giữ nó, tài khoản Keychain khớp.
    Không bí mật."""
    from . import channels as CH
    res = await run_in_threadpool(CH.view, _svc(), q[:200], limit)
    return {"ok": True, **res}


@router.post("/channels/sync")
async def sync_channels(request: Request):
    """Đọc lại kênh YouTube (Video Manager) + tài khoản trên phone (Android Phones) rồi trả bảng mới."""
    from . import channels as CH
    summary = await CH.sync(_svc(), CH.app_caller(request.app))
    res = await run_in_threadpool(CH.view, _svc(), "", 500)
    return {"ok": True, "summary": summary, **res}


class BrowserChannelsIn(BaseModel):
    email: str
    profile: str
    channels: List[Dict[str, Any]] = []        # [{name, handle, id}] — rỗng = chưa có kênh
    signed_in: bool = True


@router.post("/channels/browser")
async def note_browser_channels(req: BrowserChannelsIn):
    """Ghi kênh YouTube đọc được trong một hồ sơ trình duyệt đã đăng nhập Google `email` (13/12/2026) — nguồn
    «browser» của bảng kênh, cho tài khoản chưa nối Video Manager / chưa có trên phone."""
    from . import channels as CH
    try:
        res = await run_in_threadpool(CH.note_browser, _svc(), req.email, req.profile, req.channels[:50], req.signed_in)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True, **res}


@router.get("/accounts/{acc_id}")
async def get_account(acc_id: str, reveal: int = 0):
    # reveal=1: giải mã bí mật cho chủ sửa. Guest không tới được đây (gate
    # deny-default), nhưng vẫn giữ reveal là tham số tường minh để không bao
    # giờ lộ bí mật ngoài ý muốn ở đường list.
    acc = _svc().get(acc_id, reveal=bool(reveal))
    if not acc:
        raise HTTPException(404, "Không có tài khoản này")
    return acc


@router.post("/accounts")
async def create_account(req: AccountIn):
    _check_proxy(req.proxy)
    try:
        return _svc().create(req.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(400, str(e))


def _check_proxy(raw):
    from .store import proxy_host
    if raw and not proxy_host(raw):
        raise HTTPException(400, "Proxy not understood — use host:port, host:port:user:pass or user:pass@host:port")


@router.put("/accounts/{acc_id}")
async def update_account(acc_id: str, req: AccountIn):
    _check_proxy(req.proxy)
    acc = _svc().update(acc_id, req.model_dump(exclude_none=True))
    if not acc:
        raise HTTPException(404, "Không có tài khoản này")
    return acc


@router.delete("/accounts/{acc_id}")
async def delete_account(acc_id: str):
    if not _svc().delete(acc_id):
        raise HTTPException(404, "Không có tài khoản này")
    return {"status": "deleted"}


@router.post("/accounts/{acc_id}/status")
async def set_status(acc_id: str, req: StatusIn):
    try:
        acc = _svc().set_status(acc_id, req.status)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if not acc:
        raise HTTPException(404, "Không có tài khoản này")
    return acc


# ── Gán tài khoản vào một profile trình duyệt ───────────────────────────
# Đây là chỗ "agent có đủ tài khoản để giúp": két đổ credential vào config của
# profile (google_account/facebook_account/…) — đúng field auto-login đã có —
# rồi agent chạy profile đó là dùng được, mà KHÔNG bao giờ đọc mật khẩu.
_PLATFORM_FIELD = {
    "google": "google_account", "facebook": "facebook_account",
    "tiktok": "tiktok_account", "x": "x_account",
    "discord": "discord_account", "telegram": "telegram_account",
}


class AssignIn(BaseModel):
    profile: str


@router.post("/accounts/{acc_id}/assign")
async def assign_to_profile(acc_id: str, req: AssignIn):
    acc = _svc().get(acc_id, reveal=True)      # cần bí mật để ghi vào profile
    if not acc:
        raise HTTPException(404, "Không có tài khoản này")
    field = _PLATFORM_FIELD.get(acc.get("platform"))
    if not field:
        raise HTTPException(400, "Nền tảng '%s' chưa gán vào profile được "
                                 "(chỉ mạng có auto-login)" % acc.get("platform"))
    from tubecli.extensions.browser.profile_manager import update_profile, get_profile
    if not await run_in_threadpool(get_profile, req.profile):
        raise HTTPException(404, "Không có profile '%s'" % req.profile)
    payload = {field: {
        "email": acc.get("username") or "",
        "password": acc.get("secret") or "",
        "recoveryEmail": acc.get("recovery") or "",
        "twoFactorCodes": acc.get("totp") or "",
    }}
    await run_in_threadpool(lambda: update_profile(req.profile, **payload))
    # Ghi ngược: tài khoản này đang gắn ở profile nào (để UI hiện, để gỡ sau).
    profiles = list(dict.fromkeys((acc.get("profiles") or []) + [req.profile]))
    _svc().update(acc_id, {"profiles": profiles})
    return {"status": "assigned", "profile": req.profile, "field": field}


# ── Đảm bảo tài khoản CÓ profile để đăng nhập ───────────────────────────
# "Một tài khoản = một danh tính = một profile riêng." Đây là chỗ biến điều đó
# thành thật: tài khoản chưa có profile thì TỰ TẠO một cái (tên theo nhãn), đổ
# credential vào, và ghi nhớ liên kết. Gọi bao nhiêu lần cũng an toàn — đã có
# profile còn sống thì trả lại đúng cái đó, không tạo trùng. Đây cũng là action
# mà agent gọi khi cần "đăng nhập bằng tài khoản X" mà chưa có nhà cho nó.
def _sanitize_profile_name(raw: str) -> str:
    safe = "".join(c for c in str(raw or "") if c.isalnum() or c in "_-")
    return safe[:40] or "acc"


def ensure_profile_for_account(acc_id: str) -> Dict[str, Any]:
    svc = _svc()
    acc = svc.get(acc_id, reveal=True)      # cần bí mật để đổ vào profile
    if not acc:
        raise HTTPException(404, "Không có tài khoản này")
    field = _PLATFORM_FIELD.get(acc.get("platform"))
    if not field:
        raise HTTPException(400, "Nền tảng '%s' không có auto-login nên chưa "
                                 "cần profile riêng" % acc.get("platform"))
    from tubecli.extensions.browser.profile_manager import (
        get_profile, create_profile, update_profile)

    # Đã có profile chính còn tồn tại → dùng lại, không dựng trùng danh tính.
    cur = acc.get("profile")
    if cur and get_profile(cur):
        return {"profile": cur, "created": False}

    base = _sanitize_profile_name(acc.get("label") or acc.get("username")
                                  or acc.get("platform"))
    name, i = base, 1
    while get_profile(name):          # tên trùng → thêm hậu tố
        i += 1
        name = ("%s_%d" % (base[:37], i))
    create_profile(name, proxy=acc.get("proxy") or "")
    update_profile(name, **{field: {
        "email": acc.get("username") or "", "password": acc.get("secret") or "",
        "recoveryEmail": acc.get("recovery") or "", "twoFactorCodes": acc.get("totp") or "",
    }})
    profiles = list(dict.fromkeys((acc.get("profiles") or []) + [name]))
    svc.update(acc_id, {"profile": name, "profiles": profiles})
    return {"profile": name, "created": True}


@router.post("/accounts/{acc_id}/ensure-profile")
async def api_ensure_profile(acc_id: str):
    return await run_in_threadpool(ensure_profile_for_account, acc_id)


# ── Import hàng loạt từ Excel/CSV (tiện ích phụ) ────────────────────────
# Không phải trọng tâm (két là để quản lý cá nhân), nhưng ai có sẵn file như
# nuoi_tai_khoan_template thì nạp một phát. Ánh xạ cột → field là XÁC ĐỊNH,
# không đụng AI: cột nào rõ nghĩa cột nấy.
_COL_ALIASES = {
    "platform": "platform", "nền tảng": "platform",
    "label": "label", "tên": "label", "nhãn": "label",
    "username": "username", "email": "username", "google_email": "username",
    "user": "username", "handle": "username", "tài khoản": "username",
    "secret": "secret", "password": "secret", "google_password": "secret",
    "mật khẩu": "secret", "pass": "secret",
    "recovery": "recovery", "google_recovery": "recovery", "khôi phục": "recovery",
    "totp": "totp", "2fa": "totp", "google_2fa": "totp", "twofa": "totp",
    "notes": "notes", "ghi chú": "notes", "note": "notes",
    "recovery email": "recovery", "recovery_email": "recovery", "recovery mail": "recovery", "recovermail": "recovery",
    "email khôi phục": "recovery", "mail khôi phục": "recovery",
    "proxy": "proxy", "group": "group", "nhóm": "group",
}


class ImportIn(BaseModel):
    rows: List[Dict[str, Any]] = []            # [{cột: giá trị}] client đã parse
    default_platform: Optional[str] = "generic"
    # Dán từ bảng tính (24/11/2026): cả lô vào MỘT nhóm; trùng nền tảng + email thì cập nhật (hoặc bỏ qua).
    group: Optional[str] = None
    on_exists: Optional[str] = None            # None = cách cũ (luôn tạo mới); "update" | "skip"


@router.post("/import")
async def import_rows(req: ImportIn):
    """Nhận các dòng đã tách sẵn (client đọc file, gửi lên JSON). Mỗi dòng có
    ít nhất username thì tạo một mục; dòng trống bỏ qua."""
    if req.on_exists in ("update", "skip"):
        return await run_in_threadpool(_bulk, req)
    made = skipped = 0
    for raw in (req.rows or []):
        norm = {}
        for k, v in (raw or {}).items():
            key = _COL_ALIASES.get(str(k).strip().lower())
            if key and v not in (None, ""):
                norm[key] = str(v).strip()
        if not norm.get("username") and not norm.get("secret"):
            skipped += 1
            continue
        norm.setdefault("platform", req.default_platform or "generic")
        if norm["platform"] not in __import__(
                "tubecli.extensions.keychain.store", fromlist=["PLATFORMS"]).PLATFORMS:
            norm["platform"] = "generic"
        if not norm.get("label"):
            norm["label"] = norm.get("username") or norm["platform"]
        try:
            _svc().create(norm)
            made += 1
        except Exception:
            skipped += 1
    return {"status": "ok", "created": made, "skipped": skipped,
            "counts": _svc().counts()}


def _bulk(req: "ImportIn") -> Dict[str, Any]:
    """Dán hàng loạt: chuẩn hoá cột, gắn nhóm, ghi một lần. Không bao giờ trả bí mật."""
    from .store import PLATFORMS, clean_group
    default = (req.default_platform or "generic").lower()
    default = default if default in PLATFORMS else "generic"
    rows = []
    for i, raw in enumerate(req.rows or [], 1):
        norm: Dict[str, Any] = {"_line": (raw or {}).get("_line") or i}
        for k, v in (raw or {}).items():
            key = _COL_ALIASES.get(str(k).strip().lower())
            if key and v not in (None, ""):
                # bí mật giữ nguyên (mật khẩu có thể có dấu cách) — chỉ bỏ xuống dòng / tab thừa ở hai đầu
                norm[key] = str(v).strip("\r\n\t") if key in ("secret", "recovery", "totp") else str(v).strip()
        if len(norm) == 1:
            continue                                   # dòng trống
        if norm.get("platform", "").lower() not in PLATFORMS:
            norm["platform"] = default
        if req.group is not None:
            norm["group"] = clean_group(req.group)
        if norm.get("totp"):
            norm["totp"] = norm["totp"].replace(" ", "") if len(norm["totp"].split()) > 1 and all(
                len(p) <= 8 for p in norm["totp"].split()) else norm["totp"]
        rows.append(norm)
    out = _svc().bulk_upsert(rows, on_exists=req.on_exists or "update")
    out.update(status="ok", counts=_svc().counts(), groups=_svc().groups())
    return out

