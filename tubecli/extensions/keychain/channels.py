"""Tài khoản ↔ kênh (YouTube / TikTok / Facebook) ↔ phone Android — đồng bộ + tra cứu (user 7/12/2026: «quản lý
kênh, page, tiktok đồng bộ với Video Manager, Android Phones và Keychain; 1 phone quản lý nhiều account; agent hỏi
theo tên kênh hoặc email thì xác định được kênh + phone»).

Hai nguồn, đọc bằng API của chính TubeCLI trong tiến trình (không cần sửa extension nào):
  video_manager — GET /api/v1/video_manager/accounts?provider=youtube, rồi mỗi email GET /channels?provider=youtube
                  ⇒ mọi kênh YouTube (cả kênh thương hiệu) của từng Google đã cấp quyền OAuth
  phone         — GET /api/v1/android/find ⇒ mỗi phone: các Google đang đăng nhập (nhiều), @TikTok, tên Facebook,
                  và kênh YouTube đọc được trong APP YouTube của phone (android_app_youtube_channels / lượt đăng)
  browser       — (13/12/2026) kênh YouTube đọc trong một HỒ SƠ TRÌNH DUYỆT đã đăng nhập Google đó (youtube.com/account,
                  /handle, /account_advanced). Ghi lẻ từng tài khoản qua note_browser (POST /channels/browser) —
                  sync() KHÔNG đọc lại nguồn này (đồng bộ không mở trình duyệt), nên dữ liệu giữ tới lần ghi sau.

Kết quả vào bảng liên kết của két (store.replace_links) — KHÔNG có bí mật, chỉ tên kênh / id / phone. Khi đọc, mỗi
dòng được ghép với tài khoản Keychain cùng email / @handle / tên (nếu có): email chưa có trong két vẫn tra được.
Một email lỗi token giữ kênh đã biết lần trước (kèm lỗi), không bị xoá.
"""
import asyncio
import json
import logging
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

from .store import link_key

logger = logging.getLogger("KeychainChannels")

AGENT_HEADER = "keychain_channels"
YT_CONCURRENCY = 4
CALL_TIMEOUT_S = 45
STALE_S = 6 * 3600                 # quá lâu chưa đồng bộ ⇒ công cụ MCP tự đồng bộ lại

Call = Callable[[str, str, Optional[Dict[str, Any]]], Awaitable[Tuple[int, Any]]]

_sync_lock: Optional[asyncio.Lock] = None
_last_summary: Dict[str, Any] = {}


def app_caller(app) -> Call:
    """Gọi route TubeCLI ngay trong tiến trình (ASGI, từ 127.0.0.1) — trả (status, json hoặc chữ)."""
    import httpx

    async def call(method: str, path: str, query: Optional[Dict[str, Any]] = None) -> Tuple[int, Any]:
        transport = httpx.ASGITransport(app=app, client=("127.0.0.1", 0))
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1",
                                     headers={"X-TubeCLI-Agent": AGENT_HEADER}) as c:
            r = await asyncio.wait_for(c.request(method, path, params=query or None), CALL_TIMEOUT_S)
            try:
                return r.status_code, r.json()
            except ValueError:
                return r.status_code, r.text
    return call


def _detail(body) -> str:
    if isinstance(body, dict):
        body = body.get("detail") or body.get("error") or body.get("message") or ""
    return str(body or "").split(" Detail:")[0][:160]        # bỏ phần HttpError dài của Video Manager


# ── nguồn: Video Manager (YouTube) ─────────────────────────────────────────
def _yt_channel(c: Dict[str, Any]) -> Dict[str, Any]:
    extra = c.get("extra") if isinstance(c.get("extra"), dict) else {}
    cid = str(c.get("id") or "")
    handle = str(c.get("custom_url") or extra.get("custom_url") or "").strip()
    if handle and not handle.startswith("@"):
        handle = "@" + handle
    return {"platform": "youtube", "id": cid, "name": str(c.get("title") or "")[:200], "handle": handle[:120],
            "url": str(c.get("url") or (f"https://www.youtube.com/channel/{cid}" if cid else ""))[:300],
            "subscribers": c.get("subscribers"), "videos": c.get("video_count")}


async def collect_youtube(call: Call, prev: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], List[str], bool]:
    """(entries, errors, ok). ok=False = nguồn hỏng hẳn (giữ dữ liệu cũ)."""
    try:
        st, body = await call("GET", "/api/v1/video_manager/accounts", {"provider": "youtube"})
    except Exception as e:  # noqa: BLE001
        return [], [f"Video Manager did not answer: {e}"[:200]], False
    if st == 404:
        return [], ["Video Manager is not installed — YouTube channels are not read"], False
    if st != 200 or not isinstance(body, dict):
        return [], [f"Video Manager accounts: HTTP {st} {_detail(body)}"], False
    accs: Dict[str, Dict[str, Any]] = {}
    for a in body.get("accounts") or []:
        email = str(a.get("email") or "").strip()
        if "@" not in email:
            continue
        cur = accs.get(email.lower())
        if not cur or (cur.get("status") != "active" and a.get("status") == "active"):
            accs[email.lower()] = a
    sem = asyncio.Semaphore(YT_CONCURRENCY)
    errors: List[str] = []

    async def one(a: Dict[str, Any]) -> Dict[str, Any]:
        email = str(a["email"]).strip()
        entry = {"platform": "google", "account": email, "auth": str(a.get("status") or "")}
        async with sem:
            try:
                st, b = await call("GET", "/api/v1/video_manager/channels", {"provider": "youtube", "email": email})
            except Exception as e:  # noqa: BLE001
                st, b = 0, str(e)
        if st == 200 and isinstance(b, dict):
            entry["channels"] = [_yt_channel(c) for c in (b.get("channels") or []) if isinstance(c, dict)]
            return entry
        msg = f"{email}: YouTube HTTP {st} {_detail(b)}".strip()
        errors.append(msg)
        old = ((prev.get(link_key("google", email)) or {}).get("by") or {}).get("video_manager") or {}
        entry["channels"] = old.get("channels") or []          # giữ kênh đã biết
        entry["error"] = msg[:200]
        return entry

    entries = await asyncio.gather(*(one(a) for a in accs.values()))
    return list(entries), errors, True


# ── nguồn: Android Phones ──────────────────────────────────────────────────
async def collect_phones(call: Call) -> Tuple[List[Dict[str, Any]], List[str], bool]:
    try:
        st, body = await call("GET", "/api/v1/android/find", None)
    except Exception as e:  # noqa: BLE001
        return [], [f"Android Phones did not answer: {e}"[:200]], False
    if st == 404:
        return [], ["Android Phones is not installed (or too old to list accounts) — phones are not read"], False
    if st != 200 or not isinstance(body, dict) or not body.get("ok", True):
        return [], [f"Android Phones: HTTP {st} {_detail(body)}"], False
    by: Dict[str, Dict[str, Any]] = {}
    for p in body.get("phones") or []:
        pid = str(p.get("id") or "")
        if not pid:
            continue
        for a in p.get("accounts") or []:
            plat = str(a.get("platform") or "").lower()
            acc = str(a.get("account") or "").strip()
            key = link_key(plat, acc)
            if not key or plat not in ("google", "tiktok", "facebook"):
                continue
            e = by.setdefault(key, {"platform": plat, "account": acc, "phones": [], "channels": []})
            e["phones"].append({"id": pid, "name": str(p.get("name") or pid)[:80], "state": p.get("state") or "",
                                "signedIn": bool(a.get("signedIn")), "chosen": bool(a.get("chosen"))})
            for c in (a.get("youtube") or []) if plat == "google" else []:   # kênh trong app YouTube của phone
                if not isinstance(c, dict) or not (c.get("handle") or c.get("name")):
                    continue
                h = str(c.get("handle") or "").strip()[:120]
                ch = next((x for x in e["channels"] if x["platform"] == "youtube"
                           and _chan_sig(x) == _chan_sig({"platform": "youtube", "handle": h, "name": c.get("name")})),
                          None)
                if ch is None:
                    ch = {"platform": "youtube", "id": "", "name": str(c.get("name") or "")[:200], "handle": h,
                          "url": f"https://www.youtube.com/{h}" if h.startswith("@") else "", "phones": []}
                    e["channels"].append(ch)
                if pid not in ch["phones"]:
                    ch["phones"].append(pid)
            if plat == "tiktok" and not e["channels"]:
                h = acc.lstrip("@")
                e["channels"].append({"platform": "tiktok", "id": "", "name": "@" + h, "handle": "@" + h,
                                      "url": f"https://www.tiktok.com/@{h}"})
            elif plat == "facebook" and not e["channels"]:
                e["channels"].append({"platform": "facebook", "id": "", "name": acc[:200], "handle": "",
                                      "url": "", "page": bool(a.get("page"))})
    return list(by.values()), [], True


def _chan_sig(c: Dict[str, Any]) -> Tuple[str, str]:
    """Khoá gộp kênh: YouTube theo @handle (Video Manager có id, app trên phone chỉ có @handle), còn lại theo id/tên."""
    h = str(c.get("handle") or "").strip().lower()
    if c.get("platform") == "youtube" and h:
        return ("youtube", h if h.startswith("@") else "@" + h)
    return (str(c.get("platform") or ""), str(c.get("id") or c.get("name") or "").lower())


# ── đồng bộ ────────────────────────────────────────────────────────────────
async def sync(store, call: Call) -> Dict[str, Any]:
    """Đọc lại cả hai nguồn rồi ghi bảng liên kết. Hai lượt cùng lúc ⇒ lượt sau chờ và trả kết quả lượt trước."""
    global _sync_lock, _last_summary
    if _sync_lock is None:
        _sync_lock = asyncio.Lock()
    if _sync_lock.locked():
        async with _sync_lock:
            return dict(_last_summary)
    async with _sync_lock:
        prev = store.links().get("links") or {}
        (yt, yt_err, yt_ok), (ph, ph_err, ph_ok) = await asyncio.gather(collect_youtube(call, prev),
                                                                         collect_phones(call))
        store.replace_links("video_manager", yt, yt_err, yt_ok)
        store.replace_links("phone", ph, ph_err, ph_ok)
        _last_summary = {
            "youtube": {"ok": yt_ok, "accounts": len(yt), "channels": sum(len(e.get("channels") or []) for e in yt),
                        "errors": yt_err[:20]},
            "phones": {"ok": ph_ok, "phones": len({p["id"] for e in ph for p in e["phones"]}), "accounts": len(ph),
                       "errors": ph_err[:20]},
        }
        return dict(_last_summary)


def stale(store, max_age: int = STALE_S) -> bool:
    from datetime import datetime, timezone
    meta = store.links().get("meta") or {}
    times = [m.get("tried_at") for src, m in meta.items() if src != "browser" and m.get("tried_at")]
    if not times:
        return True
    try:
        last = max(datetime.fromisoformat(t) for t in times)
    except ValueError:
        return True
    return (datetime.now(timezone.utc) - last).total_seconds() > max_age


# ── nguồn: hồ sơ trình duyệt (ghi lẻ) ─────────────────────────────────────
def note_browser(store, email: str, profile: str, channels: List[Dict[str, Any]], signed_in: bool = True) -> Dict[str, Any]:
    """Ghi kênh YouTube thấy trong hồ sơ trình duyệt `profile` đang đăng nhập Google `email`.

    channels = [{name, handle, id}] (rỗng = tài khoản CHƯA có kênh). Giữ thông tin của các hồ sơ khác cùng email;
    hồ sơ này thì thay bằng lần đọc mới. Không bí mật."""
    email = " ".join(str(email or "").split())
    profile = str(profile or "").strip()[:120]
    if "@" not in email or not profile:
        raise ValueError("email and profile are required")
    prev = ((store.links().get("links") or {}).get(link_key("google", email)) or {}).get("by", {}).get("browser") or {}
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    profiles = [x for x in prev.get("profiles") or [] if isinstance(x, dict) and x.get("name") != profile]
    profiles.append({"name": profile, "signedIn": bool(signed_in), "checked_at": now})
    chans = [dict(c, profiles=[q for q in (c.get("profiles") or []) if q != profile])
             for c in prev.get("channels") or [] if isinstance(c, dict)]
    for c in channels or []:
        if not isinstance(c, dict):
            continue
        cid = str(c.get("id") or "").strip()[:64]
        h = str(c.get("handle") or "").strip()[:120]
        if h and not h.startswith("@"):
            h = "@" + h
        name = str(c.get("name") or "").strip()[:200]
        if not (cid or h or name):
            continue
        new = {"platform": "youtube", "id": cid, "name": name, "handle": h,
               "url": f"https://www.youtube.com/channel/{cid}" if cid else (f"https://www.youtube.com/{h}" if h else "")}
        cur = next((x for x in chans if _chan_sig(x) == _chan_sig(new)), None)
        if cur is None:
            cur = dict(new, profiles=[])
            chans.append(cur)
        else:
            cur.update({k: v for k, v in new.items() if v})
        cur["profiles"] = sorted(set(cur.get("profiles") or []) | {profile})
    chans = [c for c in chans if c.get("profiles")]       # kênh không còn hồ sơ nào thấy ⇒ bỏ khỏi nguồn này
    store.upsert_link("browser", {"platform": "google", "account": email, "profiles": profiles, "channels": chans})
    return {"account": email, "profile": profile, "channels": [c for c in chans if profile in c["profiles"]]}


# ── tra cứu ────────────────────────────────────────────────────────────────
def _kc_keys(a: Dict[str, Any]) -> List[str]:
    plat = a.get("platform")
    if plat == "google":
        return [link_key("google", a.get("username"))]
    if plat in ("tiktok", "facebook"):
        return [k for k in {link_key(plat, a.get("username")), link_key(plat, a.get("label"))} if k]
    return []


def _kc_brief(a: Dict[str, Any]) -> Dict[str, Any]:
    return {"id": a.get("id"), "platform": a.get("platform"), "label": a.get("label") or "",
            "username": a.get("username") or "", "group": a.get("group") or "", "status": a.get("status") or ""}


def view(store, query: str = "", limit: int = 200) -> Dict[str, Any]:
    """Mỗi dòng = một tài khoản (Google / TikTok / Facebook) với kênh, phone và tài khoản Keychain khớp (nếu có).
    Gồm cả tài khoản Keychain chưa có kênh/phone nào (tra theo email vẫn ra). query khớp email, @handle, tên/id/URL
    kênh, tên/id phone, nhãn/nhóm Keychain; khớp trọn xếp trước."""
    data = store.links()
    links, meta = data.get("links") or {}, data.get("meta") or {}
    accounts = store.list()
    kc_by: Dict[str, Dict[str, Any]] = {}
    for a in accounts:
        for k in _kc_keys(a):
            kc_by.setdefault(k, a)
    rows: Dict[str, Dict[str, Any]] = {}
    for key, ln in links.items():
        by = ln.get("by") or {}
        vm, ph, br = by.get("video_manager") or {}, by.get("phone") or {}, by.get("browser") or {}
        chans, seen = [], {}
        # via: đường đăng biết được — video_manager (API, theo token) / phone (app YouTube trên phone) /
        # browser (hồ sơ trình duyệt đã đăng nhập)
        for src, lst in (("video_manager", vm.get("channels") or []), ("phone", ph.get("channels") or []),
                         ("browser", br.get("channels") or [])):
            for c in lst:
                sig = _chan_sig(c)
                cur = seen.get(sig)
                if cur is None:
                    cur = dict(c)
                    if c.get("platform") == "youtube":
                        cur["via"] = []
                    seen[sig] = cur
                    chans.append(cur)
                elif src == "phone" and c.get("phones"):
                    cur["phones"] = sorted(set(cur.get("phones") or []) | set(c["phones"]))
                elif src == "browser" and c.get("profiles"):
                    cur["profiles"] = sorted(set(cur.get("profiles") or []) | set(c["profiles"]))
                if c.get("platform") == "youtube" and src not in cur["via"]:
                    cur["via"].append(src)
        row = {"platform": ln.get("platform"), "account": ln.get("account"), "channels": chans,
               "phones": ph.get("phones") or [], "profiles": br.get("profiles") or [],
               "youtube_auth": vm.get("auth") or "", "error": vm.get("error") or ""}
        kc = kc_by.get(key)
        row["keychain"] = _kc_brief(kc) if kc else None
        rows[key] = row
    for a in accounts:
        keys = _kc_keys(a)
        if keys and not any(k in rows for k in keys):
            rows[keys[0]] = {"platform": a.get("platform"), "account": a.get("username") or a.get("label"),
                             "channels": [], "phones": [], "profiles": [], "youtube_auth": "", "error": "",
                             "keychain": _kc_brief(a)}
    out = list(rows.values())
    q = " ".join(str(query or "").split()).lower()
    if q:
        qh = q.lstrip("@")

        def fields(r):
            kc = r.get("keychain") or {}
            vals = [r.get("account"), kc.get("label"), kc.get("username"), kc.get("group")]
            for c in r["channels"]:
                vals += [c.get("name"), c.get("id"), c.get("handle"), c.get("url")]
            for p in r["phones"]:
                vals += [p.get("id"), p.get("name")]
            for p in r.get("profiles") or []:
                vals.append(p.get("name"))
            return [str(v).lower() for v in vals if v]

        def rank(r):
            fs = fields(r)
            if any(f == q or f.lstrip("@") == qh for f in fs):
                return 0
            if any(q in f or (qh and qh in f.lstrip("@")) for f in fs):
                return 1
            return None
        ranked = [(rank(r), r) for r in out]
        out = [r for k, r in sorted(((k, r) for k, r in ranked if k is not None), key=lambda x: x[0])]
    else:
        out.sort(key=lambda r: (r["keychain"] is None, r.get("platform") or "", str(r.get("account") or "").lower()))
    return {"rows": out[:max(1, min(int(limit or 200), 1000))], "total": len(out), "sources": meta}


def text(res: Dict[str, Any], query: str = "") -> str:
    """Chữ cho agent (MCP): mỗi tài khoản một khối, phone kèm id để gọi android_open."""
    rows = res.get("rows") or []
    lines = []
    for src, m in (res.get("sources") or {}).items():
        if m.get("errors"):
            lines.append(f"({src} sync notes: {'; '.join(m['errors'][:3])})")
    if not rows:
        head = f"Nothing matches {query!r}." if query else "No accounts, channels or phones are known yet."
        return "\n".join([head + " Run keychain_channels with refresh: true to read YouTube channels (Video Manager) "
                          "and phone accounts (Android Phones) again."] + lines)
    lines.insert(0, f"{res.get('total', len(rows))} account(s){' matching ' + repr(query) if query else ''} "
                    "(channels from Video Manager / phones / browser profiles, no secrets):")
    names = {"google": "Google", "tiktok": "TikTok", "facebook": "Facebook"}
    phone_names = {p["id"]: p["name"] for r in rows for p in r.get("phones") or []}
    for r in rows:
        kc = r.get("keychain")
        tag = (f"Keychain: {kc['label'] or kc['username']}" + (f", group {kc['group']}" if kc.get("group") else "")
               + (f", {kc['status']}" if kc.get("status") and kc["status"] != "active" else "")) if kc \
            else "not in the Keychain"
        lines.append(f"- {names.get(r['platform'], r['platform'])} {r['account']} [{tag}]")
        for c in r["channels"][:20]:
            bits = [c.get("name") or c.get("handle") or c.get("id")]
            if c.get("handle") and c.get("handle") != c.get("name"):
                bits.append(c["handle"])
            if c.get("id"):
                bits.append(c["id"])
            if c.get("subscribers") not in (None, ""):
                bits.append(f"{c['subscribers']} subscribers")
            line = f"    {c.get('platform')} channel: " + " · ".join(str(b) for b in bits if b)
            via = c.get("via") or []
            if c.get("platform") == "youtube" and via:
                ways = []
                if "video_manager" in via:
                    ways.append("Video Manager API (youtube_* tools, by channel id)")
                if "phone" in via:
                    ways.append("YouTube app on " + ", ".join(f"{phone_names.get(d, d)} (device {d})"
                                                              for d in c.get("phones") or []))
                if "browser" in via and c.get("profiles"):
                    ways.append("browser profile " + ", ".join(c["profiles"]))
                line += " — can post via " + " and ".join(ways)
            lines.append(line)
        if r.get("error"):          # token hết hạn mà vẫn tự làm mới được thì không báo — chỉ báo khi đọc hỏng thật
            lines.append(f"    YouTube channels could not be read now ({r['error']}) — re-authorize the email in "
                         "Video Manager; channels shown are from the last good read")
        for p in r["phones"][:10]:
            how = "signed in" if p.get("signedIn") else "chosen for it, not signed in yet"
            lines.append(f"    phone: {p['name']} (device {p['id']}, {p.get('state') or 'unknown'}) — {how}")
        for p in (r.get("profiles") or [])[:10]:
            how = "signed in" if p.get("signedIn") else "not signed in"
            when = f", checked {p['checked_at'][:16].replace('T', ' ')} UTC" if p.get("checked_at") else ""
            lines.append(f"    browser profile: {p['name']} — {how}{when}")
        if r.get("profiles") and r["platform"] == "google" and not any(c.get("platform") == "youtube" for c in r["channels"]) \
                and any(p.get("signedIn") for p in r["profiles"]):
            lines.append("    no YouTube channel yet (seen in the browser profile)")
        if not r["channels"] and not r["phones"] and not r.get("profiles"):
            lines.append("    no channel or phone known")
    return "\n".join(lines)
