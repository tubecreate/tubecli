"""
Marketplace API routes — Proxy to PHP backend.
"""
import asyncio
import json
from typing import Dict, Optional, List
from fastapi import APIRouter, HTTPException, BackgroundTasks, UploadFile, File, Form, Request, Header
from pydantic import BaseModel
from tubecli.extensions.market.market_service import market_service

router = APIRouter(prefix="/api/v1/market", tags=["market"])

_ETAG = "71cc6600bd185c57c7599a1b"

# ── Stripe & PayPal Payment Routes ──
from tubecli.extensions.market.stripe_routes import stripe_router
from tubecli.extensions.market.paypal_routes import paypal_router
router.include_router(stripe_router)
router.include_router(paypal_router)


# ── Item icon ──
# thumbnail_url của registry là đường dẫn tương đối (/images/x.png) — trình bày
# ngoài dashboard (cloud) không tự resolve được. Endpoint này gom một chỗ:
# 1) logo đóng gói sẵn trong webui/static/market_logos, 2) proxy từ registry
# (chỉ cho path /images/... hoặc URL đúng host registry — chống SSRF), 3) 404.
@router.get("/thumb")
async def market_thumb(path: str = ""):
    import os
    import re as _re
    from urllib.parse import urlsplit
    from fastapi.responses import FileResponse, Response

    logos_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                             "webui", "static", "market_logos")
    name = _re.sub(r"[^a-z0-9_-]", "_",
                   os.path.basename(path or "").rsplit(".", 1)[0].lower())
    if name:
        # Cùng bảng map đặc biệt với market.js (edu_studio/pod_ad_studio dùng chung logo)
        base = {"edu_studio": "pod_studio", "pod_ad_studio": "pod_studio"}.get(name, name)
        local = os.path.join(logos_dir, f"{base}_logo.png")
        if os.path.isfile(local):
            return FileResponse(local, media_type="image/png",
                                headers={"Cache-Control": "public, max-age=86400"})

    # Fallback: tải từ registry — giới hạn nghiêm host đích
    from tubecli.extensions.market.market_service import API_BASE
    api_origin = "{0.scheme}://{0.netloc}".format(urlsplit(API_BASE))
    if path.startswith("/"):
        url = api_origin + path
    elif path.startswith(api_origin + "/"):
        url = path
    else:
        raise HTTPException(404, "Icon not found")
    try:
        import httpx
        async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
            r = await client.get(url)
        ctype = r.headers.get("content-type", "")
        if r.status_code == 200 and ctype.startswith("image/"):
            return Response(content=r.content, media_type=ctype,
                            headers={"Cache-Control": "public, max-age=86400"})
    except Exception:
        pass
    raise HTTPException(404, "Icon not found")


# ── Check Updates ──

def _run_git(args, cwd, timeout=15):
    """Run a read-only git command that can never wedge the caller.

    Two Windows hazards make the obvious subprocess.run(capture_output=True,
    timeout=…) unsafe here, and together they once froze the whole server:

    1. `git fetch` on a repo that needs auth starts a credential helper. With
       pipes, that grandchild inherits the write ends of stdout/stderr; killing
       git does not close them. subprocess.run's post-timeout communicate()
       takes no timeout on Windows, so it blocks forever waiting on its reader
       threads. Redirecting to a temp file means there are no pipes to wait on.
    2. Nothing may prompt: a server has no one to answer. GIT_TERMINAL_PROMPT=0
       plus an empty credential.helper makes git fail fast instead of parking on
       a credential dialog.

    Returns stdout on success, or None if the command failed or timed out.
    """
    import os
    import subprocess
    import tempfile

    env = dict(os.environ)
    env.update({
        "GIT_TERMINAL_PROMPT": "0",   # never ask on the console
        "GIT_ASKPASS": "",            # …nor through an askpass helper
        "SSH_ASKPASS": "",
        "GCM_INTERACTIVE": "never",   # …nor through Git Credential Manager
    })
    cmd = ["git", "-c", "credential.helper=", *args]
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # no console flash on Windows

    with tempfile.TemporaryFile() as out:
        try:
            proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                    stdout=out, stderr=subprocess.DEVNULL,
                                    creationflags=flags)
        except OSError:
            return None
        try:
            code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()  # safe: no pipes are held open by anyone
            return None
        if code != 0:
            return None
        out.seek(0)
        return out.read().decode("utf-8", "replace")


@router.get("/check-updates")
async def check_updates():
    """Compare local extension versions with Git repositories or marketplace versions.
    Returns list of extensions that have newer versions available.
    """
    import asyncio

    # The git scan shells out per extension; on the event loop a single slow
    # fetch would stall every other request in the process.
    updates, local_extensions, git_updated = await asyncio.to_thread(_scan_git_extensions)

    return await _merge_marketplace_updates(updates, local_extensions, git_updated)


def _scan_git_extensions():
    """Inspect each installed extension. Runs in a worker thread."""
    import os
    import json
    from tubecli.config import EXTENSIONS_EXTERNAL_DIR
    from tubecli.core.extension_manager import (
        compare_versions,
        get_git_tracking_branch,
        get_git_commit_version,
    )

    ext_dir = str(EXTENSIONS_EXTERNAL_DIR)
    local_extensions = {}       # name -> info, để bước sau so với Chợ
    updates = []                # final list of updates
    git_updated = set()         # tên đã có bản mới theo git → đừng báo trùng từ Chợ

    if os.path.isdir(ext_dir):
        for entry in os.listdir(ext_dir):
            local_path = os.path.join(ext_dir, entry)
            manifest_file = os.path.join(local_path, "tubecli-extension.json")
            if not os.path.exists(manifest_file):
                continue
            try:
                with open(manifest_file, "r", encoding="utf-8-sig") as f:
                    manifest = json.load(f)
                name = manifest.get("name", entry)
                key = name.lower().replace(" ", "_")
                
                # Check if it has a git directory
                git_dir = os.path.join(local_path, ".git")
                if os.path.exists(git_dir):
                    # 1. Dynamic git update check
                    # Throttle git fetch to avoid blocking requests (throttle: 15 minutes)
                    fetch_head = os.path.join(git_dir, "FETCH_HEAD")
                    should_fetch = True
                    if os.path.exists(fetch_head):
                        import time
                        last_fetch = os.path.getmtime(fetch_head)
                        if time.time() - last_fetch < 900:
                            should_fetch = False
                    
                    if should_fetch:
                        _run_git(["fetch", "origin"], local_path, timeout=15)
                    branch = get_git_tracking_branch(local_path)

                    # Count commits behind upstream
                    behind_out = _run_git(
                        ["rev-list", "--count", f"HEAD..origin/{branch}"],
                        local_path, timeout=10,
                    )
                    commits_behind = 0
                    if behind_out:
                        try:
                            commits_behind = int(behind_out.strip())
                        except Exception:
                            pass

                    if commits_behind > 0:
                        # Fetch local standardized version
                        local_version = get_git_commit_version(local_path) or manifest.get("version", "0.0.0")
                        
                        # Fetch remote version from git manifest, fallback to remote commit date
                        remote_version = None
                        show_out = _run_git(
                            ["show", f"origin/{branch}:tubecli-extension.json"],
                            local_path, timeout=10,
                        )
                        if show_out:
                            try:
                                remote_version = json.loads(show_out).get("version")
                            except Exception:
                                pass

                        if not remote_version or compare_versions(remote_version, "2000.01.01.000000") < 0:
                            remote_version = get_git_commit_version(local_path, remote=True, branch=branch) or "2026.05.21.000000"

                        # Get remote URL
                        url_out = _run_git(["remote", "get-url", "origin"], local_path, timeout=5)
                        from tubecli.core.git_secrets import strip_credentials
                        git_url = strip_credentials(url_out)

                        updates.append({
                            "name": name,
                            "display_name": manifest.get("display_name", name),
                            "icon": manifest.get("icon", "📦"),
                            "local_version": local_version,
                            "market_version": remote_version,
                            "public_id": "",
                            "description": manifest.get("description", ""),
                            "git_url": git_url,
                            "is_git": True,
                        })
                        git_updated.add(key)

                # MỌI extension đều vào bảng so với Chợ, kể cả bản có .git.
                # Trước đây chỉ nhánh else (không .git) được ghi vào bảng, nên một
                # extension từng cài bằng git URL vĩnh viễn báo "đã mới nhất" dù Chợ
                # có bản mới hơn: git remote không có commit mới, mà đường Chợ thì
                # không bao giờ được hỏi tới. Đã có bản mới theo git thì bỏ qua ở
                # bước sau (git_updated) để không báo hai lần cùng một extension.
                local_extensions[key] = {
                    "name": name,
                    "display_name": manifest.get("display_name", name),
                    "version": manifest.get("version", "0.0.0"),
                    "icon": manifest.get("icon", "📦"),
                    "path": local_path,
                }
            except Exception:
                continue

    return updates, local_extensions, git_updated


async def _merge_marketplace_updates(updates, local_extensions, git_updated=frozenset()):
    """Bước 2: hỏi Chợ về phiên bản của các extension đã cài.

    `error` trong kết quả là thứ QUAN TRỌNG: dò hỏng và "không có gì mới" trước
    đây trả về y hệt nhau (danh sách rỗng), nên giao diện ghi "mọi extension đã ở
    bản mới nhất" cả khi nó chưa hỏi được Chợ lần nào — người dùng chờ mãi một bản
    cập nhật đã phát hành rồi (báo 10/9/2026).
    """
    from tubecli.core.extension_manager import compare_versions

    error = ""
    if local_extensions:
        try:
            market_data = await market_service.list_items(category="extension", limit=100)
            market_items = market_data.get("data") or []
            if not market_items:
                error = str(market_data.get("message") or market_data.get("error")
                            or "Chợ không trả về danh sách extension")
            # Khớp mục Chợ ↔ extension trên máy: title (khoá cũ = manifest name), RỒI tên hiển thị trên Chợ
            # (display_title, 13/12/2026) và display_name của manifest — đổi tên mục Chợ không làm máy mất cập nhật.
            by_display = {}
            for _k, _loc in local_extensions.items():
                _dn = (_loc.get("display_name") or "").strip().lower().replace(" ", "_")
                if _dn:
                    by_display.setdefault(_dn, _k)
            for item in market_items:
                item_title = (item.get("title") or "").strip().lower().replace(" ", "_")
                market_version = item.get("version", "0.0.0")
                if item_title not in local_extensions:
                    for _cand in (item.get("display_title"), item.get("title")):
                        _c = (_cand or "").strip().lower().replace(" ", "_")
                        if _c in local_extensions:
                            item_title = _c
                            break
                        if _c in by_display:
                            item_title = by_display[_c]
                            break

                if item_title in local_extensions and item_title not in git_updated:
                    local = local_extensions[item_title]
                    local_version = local["version"]

                    if compare_versions(market_version, local_version) > 0:
                        updates.append({
                            "name": local["name"],
                            "display_name": local["display_name"],
                            "icon": local["icon"],
                            "local_version": local_version,
                            "market_version": market_version,
                            "public_id": item.get("public_id", ""),
                            "description": item.get("description", ""),
                            "git_url": item.get("git_url", ""),
                            "is_git": False,
                        })
        except Exception as e:
            error = str(e)
            print(f"[Market check-updates] Error fetching marketplace items: {e}")

    return {"updates": updates, "total": len(updates), "error": error}



# ── Pydantic Models ──

class UploadRequest(BaseModel):
    title: str
    description: str = ""
    category: str  # extension, node, skill, model3d
    price: float = 0
    item_data: str  # JSON string
    visibility: str = "PUBLIC"
    tags: list = []
    version: str = "1.0.0"
    thumbnail_url: Optional[str] = None
    git_url: Optional[str] = None

class GitInstallRequest(BaseModel):
    git_url: str


class BuyRequest(BaseModel):
    item_id: str  # public_id


class ReviewRequest(BaseModel):
    item_id: str
    rating: int  # 1-5
    comment: str = ""


class DeleteRequest(BaseModel):
    public_id: str


class ProfileUpdateRequest(BaseModel):
    display_name: Optional[str] = None
    bio: Optional[str] = None
    avatar_url: Optional[str] = None


class GoogleLinkRequest(BaseModel):
    google_id: str
    google_email: str
    google_name: Optional[str] = None
    google_avatar: Optional[str] = None


# ── Helper ──

def _get_token(authorization: Optional[str]) -> str:
    """Get Bearer token from Authorization header. Raises 401 if missing."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Bạn cần đăng nhập để thực hiện thao tác này")
    return authorization.replace("Bearer ", "")


# ── Items ──

@router.get("/items")
async def list_items(
    category: Optional[str] = None,
    search: Optional[str] = None,
    sort: str = "newest",
    min_price: Optional[float] = None,
    max_price: Optional[float] = None,
    min_rating: Optional[float] = None,
    tags: Optional[str] = None,
    user_id: Optional[str] = None,
    mode: str = "public",
    page: int = 1,
    limit: int = 20,
    kind: Optional[str] = None,
):
    """List marketplace items with filters. `kind` (chỉ với category=template): content | layout."""
    return await market_service.list_items(
        category=category, search=search, sort=sort,
        min_price=min_price, max_price=max_price, min_rating=min_rating,
        tags=tags, user_id=user_id, mode=mode, page=page, limit=limit, kind=kind,
    )


@router.get("/my-items")
async def my_items(authorization: Optional[str] = Header(None)):
    """Get items listed by the current user."""
    token = _get_token(authorization)
    # Get user profile to find user_id
    profile = await market_service.get_user_profile(token)
    if profile.get("status") == "error":
        raise HTTPException(401, "Could not fetch user profile")
    # user.php returns {status, profile: {user_id, display_name, ...}}
    user_id = (
        profile.get("profile", {}).get("user_id")
        or profile.get("user", {}).get("user_id")
        or profile.get("user_id")
    )
    if not user_id:
        raise HTTPException(401, "Could not determine user ID")
    # Fetch all items by this user
    result = await market_service.list_items(user_id=user_id, limit=100)
    return result


@router.get("/items/{public_id}")
async def get_item_detail(public_id: str):
    """Get item detail with reviews and seller info."""
    result = await market_service.get_detail(public_id)
    if result.get("status") == "error":
        raise HTTPException(404, "Item not found")
    return result


@router.post("/items")
async def upload_item(req: UploadRequest, authorization: Optional[str] = Header(None)):
    """Upload a new item to the marketplace.
    Enforces unique names: if title already exists, auto-update for same author or block.
    """
    token = _get_token(authorization)

    # Check for duplicate name on market
    name_check = await market_service.check_name_exists(req.title, token)
    if name_check.get("exists"):
        if name_check.get("is_owner"):
            # Same author → auto-update existing item
            existing_id = name_check["public_id"]
            print(f"[Market] Auto-updating existing item '{req.title}' (ID: {existing_id})")
            result = await market_service.update_item(
                token=token, public_id=existing_id,
                title=req.title, description=req.description,
                category=req.category, price=req.price, item_data=req.item_data,
                visibility=req.visibility, tags=req.tags, version=req.version,
                thumbnail_url=req.thumbnail_url, git_url=req.git_url,
            )
            if result.get("error"):
                raise HTTPException(400, result["error"])
            result["auto_updated"] = True
            result["public_id"] = existing_id
            return result
        else:
            # Different author → block
            owner = name_check.get("owner_name", "another user")
            raise HTTPException(
                409,
                f"Extension name '{req.title}' is already taken by {owner}. Please choose a different name."
            )

    # No duplicate → normal upload
    result = await market_service.upload_item(
        token=token, title=req.title, description=req.description,
        category=req.category, price=req.price, item_data=req.item_data,
        visibility=req.visibility, tags=req.tags, version=req.version,
        thumbnail_url=req.thumbnail_url, git_url=req.git_url,
    )
    if result.get("error"):
        raise HTTPException(400, result["error"])
    return result


class UpdateItemRequest(BaseModel):
    title: str
    description: str = ""
    category: str
    price: float = 0
    item_data: str
    visibility: str = "PUBLIC"
    tags: list = []
    version: str = "1.0.0"
    thumbnail_url: Optional[str] = None
    git_url: Optional[str] = None


@router.put("/items/{public_id}")
async def update_item(public_id: str, req: UpdateItemRequest, authorization: Optional[str] = Header(None)):
    """Update an existing item listing on the marketplace."""
    token = _get_token(authorization)
    result = await market_service.update_item(
        token=token, public_id=public_id, title=req.title, description=req.description,
        category=req.category, price=req.price, item_data=req.item_data,
        visibility=req.visibility, tags=req.tags, version=req.version,
        thumbnail_url=req.thumbnail_url, git_url=req.git_url,
    )
    if result.get("error"):
        raise HTTPException(400, result["error"])
    return result


@router.post("/items/{public_id}/buy")
async def buy_item(public_id: str, authorization: Optional[str] = Header(None)):
    """Purchase an item."""
    token = _get_token(authorization)
    result = await market_service.buy_item(token=token, item_id=public_id)
    if result.get("status") == "error":
        raise HTTPException(400, result.get("message", "Purchase failed"))
    return result


@router.delete("/items/{public_id}")
async def delete_market_item(public_id: str, authorization: Optional[str] = Header(None)):
    """Delete an item from the marketplace (seller only)."""
    token = _get_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized: no token provided")

    result = await market_service.delete_item(item_id=public_id, token=token)
    if result.get("status") == "success":
        return result
    raise HTTPException(
        status_code=400,
        detail=result.get("message", result.get("error", "Failed to delete item"))
    )

# ── Install Extension from Market ──

def _make_install_id(name: str, public_id: str = "") -> str:
    """Create install identifier from extension name.
    No longer appends public_id — names are unique on the market.
    """
    return name.replace(" ", "_").lower()


def _builtin_extension(name: str):
    """Extension hệ thống (nằm trong lõi) có tên khớp tên trên Chợ, hay None."""
    try:
        from tubecli.core.extension_manager import extension_manager
    except Exception:       # noqa: BLE001
        return None
    want = (name or "").replace(" ", "").replace("_", "").replace("-", "").lower()
    if not want:
        return None
    for ext_name, ext in list(getattr(extension_manager, "_extensions", {}).items()):
        if getattr(ext, "extension_type", "") != "system":
            continue
        have = str(ext_name or "").replace(" ", "").replace("_", "").replace("-", "").lower()
        if have == want:
            return ext
    return None


def _check_item_installed(public_id: str, name: str, category: str) -> dict:
    """Check if an item is already installed locally.
    For extensions: scans all folders by NAME to prevent duplicates (regardless of public_id).
    For other categories: checks by name__public_id.
    """
    import os
    from tubecli.config import EXTENSIONS_EXTERNAL_DIR, DATA_DIR

    def _normalize_name(n: str) -> str:
        return (n or "").replace(" ", "").replace("_", "").replace("-", "").lower()

    install_id = _make_install_id(name, public_id)
    name_clean = name.replace(" ", "_").lower()
    name_norm = _normalize_name(name)
    installed = False
    install_path = ""
    local_version = "0.0.0"

    if category == "extension":
        # Check exact match first (name__public_id)
        ext_dir = str(EXTENSIONS_EXTERNAL_DIR / install_id)
        if os.path.isdir(ext_dir):
            installed = True
            install_path = ext_dir
        else:
            # Scan ALL folders for same extension NAME (prevent duplicate installs)
            ext_base = str(EXTENSIONS_EXTERNAL_DIR)
            if os.path.isdir(ext_base):
                for entry in os.listdir(ext_base):
                    candidate = os.path.join(ext_base, entry)
                    if not os.path.isdir(candidate):
                        continue
                    
                    # 1. Match by normalized folder name prefix
                    entry_norm = _normalize_name(entry)
                    if entry_norm == name_norm or entry_norm.startswith(name_norm + "__") or name_norm.startswith(entry_norm + "__"):
                        installed = True
                        install_path = candidate
                        break
                    
                    # 2. Also check manifest name & display name for ultimate compatibility
                    manifest_file = os.path.join(candidate, "tubecli-extension.json")
                    if os.path.exists(manifest_file):
                        try:
                            import json as _json
                            with open(manifest_file, "r", encoding="utf-8-sig") as f:
                                m = _json.load(f)
                            m_name_norm = _normalize_name(m.get("name"))
                            m_display_norm = _normalize_name(m.get("display_name"))
                            if m_name_norm == name_norm or m_display_norm == name_norm:
                                installed = True
                                install_path = candidate
                                break
                        except Exception:
                            continue
    elif category == "skill":
        skill_path = os.path.join(str(DATA_DIR), "skills", f"{install_id}.json")
        installed = os.path.isfile(skill_path)
        install_path = skill_path
    elif category == "node":
        node_path = os.path.join(str(DATA_DIR), "custom_nodes", f"{install_id}.json")
        installed = os.path.isfile(node_path)
        install_path = node_path
    elif category == "model3d":
        wf_path = os.path.join(str(DATA_DIR), "workflows", f"{install_id}.json")
        installed = os.path.isfile(wf_path)
        install_path = wf_path
    elif category == "template":
        # Mẫu sống trong Content Studio, không phải một thư mục — xem market/templates.py.
        from tubecli.extensions.market import templates as _tpl
        return {**_tpl.installed(public_id, name), "install_id": install_id}

    if not installed and category == "extension":
        # Extension NẰM TRONG LÕI (Canvas Engine từ 22/9/2026): Chợ vẫn có gói cùng tên cho lõi cũ. Máy này coi nó
        # là đã cài — không hiện nút Cài, và install_from_market từ chối cài đè (nó cập nhật cùng lõi).
        builtin = _builtin_extension(name)
        if builtin is not None:
            installed = True
            install_path = str(getattr(builtin, "extension_dir", "") or "")

    if installed and category == "extension" and install_path:
        manifest_file = os.path.join(install_path, "tubecli-extension.json")
        if os.path.exists(manifest_file):
            try:
                import json as _json
                with open(manifest_file, "r", encoding="utf-8-sig") as f:
                    m = _json.load(f)
                local_version = m.get("version", "0.0.0")
            except:
                pass

    return {"installed": installed, "path": install_path, "install_id": install_id, "local_version": local_version}


@router.get("/items/{public_id}/check-installed")
async def check_installed(public_id: str, item_name: str, category: str):
    """Check if a market item is already installed locally."""
    result = _check_item_installed(public_id, item_name, category)
    return {"status": "success", **result}

class BatchCheckItem(BaseModel):
    public_id: str
    item_name: str
    category: str

@router.post("/items/batch-check-installed")
async def batch_check_installed(items: List[BatchCheckItem]):
    """Check installed status for multiple items at once to speed up UI loading."""
    result = {}
    for item in items:
        status = _check_item_installed(item.public_id, item.item_name, item.category)
        result[item.public_id] = {"status": "success", **status}
    return {"status": "success", "data": result}


@router.post("/items/{public_id}/uninstall")
async def uninstall_from_market(public_id: str, item_name: str, category: str):
    """Uninstall a market-installed extension. Only removes files from extensions_external."""
    import os
    import shutil
    from tubecli.config import EXTENSIONS_EXTERNAL_DIR, DATA_DIR

    install_id = _make_install_id(item_name, public_id)

    if category == "extension":
        ext_dir = str(EXTENSIONS_EXTERNAL_DIR / install_id)
        if not os.path.isdir(ext_dir):
            raise HTTPException(404, "Extension not installed")
        # Safety: only allow removing from extensions_external
        ext_external_str = str(EXTENSIONS_EXTERNAL_DIR)
        real_ext = os.path.realpath(ext_dir)
        real_external = os.path.realpath(ext_external_str)
        if not real_ext.startswith(real_external):
            raise HTTPException(403, "Cannot uninstall: path outside extensions_external")
        shutil.rmtree(ext_dir)
        return {"status": "success", "message": f"'{item_name}' uninstalled successfully"}

    elif category == "skill":
        skill_path = os.path.join(str(DATA_DIR), "skills", f"{install_id}.json")
        if os.path.isfile(skill_path):
            os.remove(skill_path)
            return {"status": "success", "message": f"Skill '{item_name}' uninstalled"}
        raise HTTPException(404, "Skill not installed")

    elif category == "node":
        node_path = os.path.join(str(DATA_DIR), "custom_nodes", f"{install_id}.json")
        if os.path.isfile(node_path):
            os.remove(node_path)
            return {"status": "success", "message": f"Node '{item_name}' uninstalled"}
        raise HTTPException(404, "Node not installed")

    elif category == "model3d":
        wf_path = os.path.join(str(DATA_DIR), "workflows", f"{install_id}.json")
        if os.path.isfile(wf_path):
            os.remove(wf_path)
            return {"status": "success", "message": f"Workflow '{item_name}' uninstalled"}
        raise HTTPException(404, "Workflow not installed")

    elif category == "template":
        raise HTTPException(409, "Templates live in Content Studio — remove them there (Templates › ⋯ › Delete).")

    raise HTTPException(400, "Unknown category")


class MarketInstallRequest(BaseModel):
    item_data: str   # JSON of the extension package data
    item_name: str   # extension name
    category: str    # extension, node, skill, model3d
    force_update: bool = False
    # Tắt được, cho ca người dùng muốn tự chọn lúc khởi động lại.
    auto_restart: bool = True

@router.post("/items/{item_name}/update-local")
async def update_local_extension(item_name: str):
    """Trigger local Git update for an installed extension."""
    from tubecli.core.extension_manager import extension_manager
    
    # 1. Try direct lookup (original name)
    ext = extension_manager.get(item_name)
    
    # 2. Try normalized name lookup (e.g., "Video Manager" -> "video_manager")
    if not ext:
        normalized = item_name.replace(" ", "_").lower()
        ext = extension_manager.get(normalized)
        
    # 3. Try case-insensitive comparison on names / display names
    if not ext:
        for e in extension_manager.get_all():
            if e.name.lower() == item_name.lower():
                ext = e
                break
            
            # Check manifest display name/title
            manifest = e.get_manifest()
            if manifest.get("display_name", "").lower() == item_name.lower():
                ext = e
                break
            if manifest.get("name", "").lower() == item_name.lower():
                ext = e
                break

    if not ext:
        raise HTTPException(400, f"Extension '{item_name}' not found locally.")

    result = extension_manager.update_extension(ext.name)
    if result.get("status") == "error":
        raise HTTPException(400, result.get("message", "Update failed"))
    # update_extension đã NẠP NÓNG (gỡ route cũ, quên module cũ, nạp mã mới) thì
    # KHÔNG khởi động lại cả TubeCLI. Chỉ khi nạp nóng không được mới hẹn restart.
    if result.get("reloaded"):
        result.update({"restart_required": False, "restarting": False, "restart_seconds": 0})
    else:
        result.update(_maybe_restart_after_install(True, False, True))
    if result.get("restarting"):
        result["message"] = (result.get("message") or "Updated.") +             " The server is restarting — the page will come back on its own."
    elif result.get("restart_required"):
        result["message"] = (result.get("message") or "Updated.") +             " Run 'systemctl restart tubecli' so the new build takes effect."
    return result

@router.post("/items/install-git")
async def install_git_extension(req: GitInstallRequest):
    """Fallback to install from Git."""
    from tubecli.core.extension_manager import extension_manager
    result = extension_manager.install_from_git(req.git_url)
    if result.get("status") == "error":
        raise HTTPException(400, result.get("message", "Git install failed"))
    
    # Hot mount if extension was returned
    manifest = result.get("extension")
    if manifest and isinstance(manifest, dict):
        ext_obj = extension_manager.get(manifest.get("name"))
        if ext_obj:
            import sys as _sys
            ext_d = getattr(ext_obj, 'extension_dir', None)
            if ext_d and ext_d not in _sys.path:
                _sys.path.insert(0, ext_d)
            try:
                from tubecli.api.server import app
                ext_router = ext_obj.get_routes()
                if ext_router:
                    app.include_router(ext_router)
                    print(f"[Market/Git] Hot-mounted routes for {ext_obj.name}")
            except Exception as e:
                print(f"[Market/Git] Could not hot-mount routes (restart server to activate): {e}")

            try:
                nodes = ext_obj.get_nodes()
                if nodes:
                    from tubecli.core.workflow_engine import WorkflowEngine
                    WorkflowEngine.NODE_REGISTRY.update(nodes)
                    print(f"[Market/Git] Registered workflow nodes for {ext_obj.name}")
            except Exception:
                pass
                
            try:
                ext_obj.on_install()
            except Exception:
                pass

    return result



def _maybe_restart_after_install(was_installed: bool, force: bool,
                                 auto: bool = True) -> dict:
    """Có cần khởi động lại không, và đã hẹn được chưa.

    Chỉ hẹn khi THỰC SỰ cần: cập nhật đè lên bản đang chạy, hoặc nạp nóng hỏng.
    Cài mới mà nạp nóng trót lọt thì đừng đá người dùng ra khỏi phiên làm việc
    vì một lý do không có thật.

    Không hẹn được (chạy tay, không có systemd) thì nói thật để người dùng tự
    khởi động lại — im lặng rồi để họ dùng bản cũ mới là tệ nhất.
    """
    need = bool(was_installed or force)
    if not need:
        return {"restart_required": False, "restarting": False, "restart_seconds": 0}
    if not auto:
        return {"restart_required": True, "restarting": False, "restart_seconds": 0}
    try:
        from tubecli.api.server import _schedule_restart
        ok = _schedule_restart(delay=1.5)
    except Exception:
        ok = False
    return {"restart_required": True, "restarting": bool(ok),
            "restart_seconds": 8 if ok else 0}


@router.post("/items/{public_id}/install")
async def install_from_market(public_id: str, req: MarketInstallRequest,
                              authorization: Optional[str] = Header(None)):
    """Install a purchased extension from the market.

    For category='extension': extracts full extension package to extensions_external/
    For category='skill': saves as a skill JSON file
    For category='node': registers as a custom node
    """
    import json as json_lib
    import sys
    import subprocess
    from tubecli.config import EXTENSIONS_EXTERNAL_DIR, DATA_DIR

    # Chợ trả item_data = "" khi chưa có gói trong kho (R2 thiếu object, hoặc item mới
    # chỉ đăng metadata). Rỗng KHÔNG phải lỗi cú pháp — coi như {} rồi đi tiếp các
    # đường lui bên dưới (tải từ chợ → git_url → nguồn cục bộ), để người dùng nhận
    # được câu báo đúng bệnh thay vì "Invalid item_data JSON".
    if isinstance(req.item_data, str) and not req.item_data.strip():
        item_data = {}
    else:
        try:
            item_data = json_lib.loads(req.item_data) if isinstance(req.item_data, str) else req.item_data
        except json_lib.JSONDecodeError:
            raise HTTPException(400, "Invalid item_data JSON")

    category = req.category
    name = req.item_name.replace(" ", "_").lower()
    install_id = _make_install_id(req.item_name, public_id)

    # Check for duplicate installation by public_id
    check = _check_item_installed(public_id, req.item_name, category)
    if check["installed"] and not req.force_update:
        raise HTTPException(
            409,
            detail={
                "message": f"'{req.item_name}' (ID: {public_id}) is already installed",
                "already_installed": True,
                "path": check["path"],
            },
        )

    # MẪU (29/9/2026: «khi chủ server mua thì tải dữ liệu về máy»): tải gói đã mua bằng khoá Chợ của
    # người dùng rồi nhập thẳng vào Content Studio của máy — market/templates.py.
    if category == "template":
        from tubecli.extensions.market import templates as _tpl
        version = str(item_data.get("version") or "") if isinstance(item_data, dict) else ""
        try:
            out = await _tpl.install(public_id, req.item_name, _get_token(authorization),
                                     version=version, force_update=req.force_update)
        except _tpl.TemplateInstallError as e:
            raise HTTPException(e.status, str(e))
        n = len(out["saved"])
        msg = (f"Template '{req.item_name}' installed into Content Studio ({n} template(s) added)" if n
               else f"Template '{req.item_name}' is already in Content Studio — nothing new to add")
        return {"status": "success", "type": "template", "message": msg, "open": "content_studio", **out}

    if category == "extension" and _builtin_extension(req.item_name) is not None:
        raise HTTPException(
            409,
            detail={"message": (f"'{req.item_name}' is built into this TubeCLI and updates together with it — "
                                "nothing to install from the Market."),
                    "already_installed": True, "builtin": True,
                    "path": str(getattr(_builtin_extension(req.item_name), "extension_dir", "") or "")},
        )

    if category == "extension":
        # Full extension install: item_data should contain manifest + files info
        ext_dir = str(EXTENSIONS_EXTERNAL_DIR / install_id)
        import os
        import shutil
        # Đã cài (khớp theo tên thư mục / manifest name / display_name) ⇒ cập nhật ĐÈ đúng thư mục đó. Trước 13/12/2026
        # thư mục luôn = tên mục Chợ ⇒ đổi tên mục Chợ (22/11: «Android Window» → «Android Phones») làm máy cài thêm
        # một bản thứ hai vào thư mục mới, bản cũ vẫn chạy.
        _prev = check.get("path") or ""
        if check.get("installed") and _prev and os.path.isdir(_prev) and \
                os.path.dirname(os.path.abspath(_prev)) == os.path.abspath(str(EXTENSIONS_EXTERNAL_DIR)):
            ext_dir = _prev
        # CÓ SẴN hay chưa phải xem TRƯỚC khi tạo thư mục: đây là dấu hiệu duy
        # nhất phân biệt "cài mới" với "cập nhật", mà hai ca ấy khác nhau ở chỗ
        # sống còn — cập nhật thì route bản cũ đã nằm sẵn trong bảng định tuyến
        # và luôn thắng route vừa nạp: phải NẠP NÓNG (gỡ route cũ) hoặc khởi động lại.
        was_installed = os.path.isdir(ext_dir) and bool(os.listdir(ext_dir))
        os.makedirs(ext_dir, exist_ok=True)

        # ── Step 1: Try to get files from item_data ──
        # Sometimes item_data is double-encoded JSON string
        def _unwrap_item_data(data):
            """Recursively unwrap item_data: JSON strings, and the gzip+b64
            envelope large extensions upload to stay under the market server's
            request-size limit ({"format": "gzip+b64", "data": "<base64>"})."""
            if isinstance(data, str):
                try:
                    data = json_lib.loads(data)
                    return _unwrap_item_data(data)  # recurse in case of double-encoding
                except (json_lib.JSONDecodeError, TypeError):
                    pass
            if isinstance(data, dict) and data.get("format") == "gzip+b64" and data.get("data"):
                try:
                    import gzip as _gzip
                    import base64 as _b64
                    raw = _gzip.decompress(_b64.b64decode(data["data"])).decode("utf-8")
                    return _unwrap_item_data(raw)
                except Exception as e:
                    print(f"[Market] Failed to decompress packed item_data: {e}")
            return data

        item_data = _unwrap_item_data(item_data)

        dl_error = ""
        # ── Step 2: If no files, download from server ──
        if not (isinstance(item_data, dict) and "files" in item_data):
            print(f"[Market] item_data has no 'files' key, trying download-data.php...")
            try:
                dl = await market_service.download_item_data(public_id)
                if dl.get("status") == "success" and dl.get("item_data"):
                    server_data = _unwrap_item_data(dl["item_data"])
                    if isinstance(server_data, dict) and "files" in server_data:
                        item_data = server_data
                        print(f"[Market] Downloaded {len(item_data['files'])} files from server")
                    else:
                        print(f"[Market] Server returned item_data but no 'files' key: {type(server_data)}")
                else:
                    dl_error = str(dl.get("message") or dl.get("status") or "")
                    print(f"[Market] download-data.php returned: {dl.get('status')} {dl.get('message') or ''}")
            except Exception as e:
                print(f"[Market] Download item_data failed: {e}")

        # ── Step 3: Write files if available ──
        if isinstance(item_data, dict) and "files" in item_data:
            for file_info in item_data["files"]:
                fpath = os.path.join(ext_dir, file_info["path"])
                os.makedirs(os.path.dirname(fpath), exist_ok=True)
                # File nhị phân (font .ttf của Content Studio) đi bằng content_b64;
                # pack vẫn kèm content="" để bản cài cũ không vỡ (ghi file rỗng).
                if file_info.get("content_b64"):
                    import base64 as _b64f
                    with open(fpath, "wb") as f:
                        f.write(_b64f.b64decode(file_info["content_b64"]))
                    continue
                with open(fpath, "w", encoding="utf-8") as f:
                    f.write(file_info.get("content") or "")
            print(f"[Market] Wrote {len(item_data['files'])} files to {ext_dir}")
        else:
            # ── Fallback 1: git_url backup ──
            source_dir = None
            git_url = item_data.get("git_url") if isinstance(item_data, dict) else None
            # Extract git_url from meta tags if API included it there or in top level
            if not git_url and isinstance(item_data, dict) and item_data.get("tags"):
                for tag in item_data.get("tags", []):
                    if isinstance(tag, str) and tag.startswith("git_url:"):
                        git_url = tag.replace("git_url:", "")
                        break
                        
            if git_url:
                print(f"[Market] Fallback to Git Install: {git_url}")
                from tubecli.core.extension_manager import extension_manager
                # Xóa thư mục rỗng chuẩn bị nãy giờ vì git clone cần trống
                shutil.rmtree(ext_dir, ignore_errors=True)
                git_res = extension_manager.install_from_git(git_url)
                if git_res.get("status") == "success":
                    return {"status": "success", "message": git_res.get("message"), "type": "extension", "restart_required": False}
                else:
                    raise HTTPException(500, f"Git fallback install failed: {git_res.get('message')}")
            
            # ── Fallback 2: Local source ──
            # Check extensions_external for a folder matching the extension name
            if os.path.isdir(str(EXTENSIONS_EXTERNAL_DIR)):
                for entry in os.listdir(str(EXTENSIONS_EXTERNAL_DIR)):
                    candidate = os.path.join(str(EXTENSIONS_EXTERNAL_DIR), entry)
                    if not os.path.isdir(candidate) or candidate == ext_dir:
                        continue
                    manifest_file = os.path.join(candidate, "tubecli-extension.json")
                    if os.path.exists(manifest_file):
                        try:
                            with open(manifest_file, "r", encoding="utf-8-sig") as f:
                                m = json.load(f)
                            if m.get("name", "").lower().replace(" ", "_") == name:
                                source_dir = candidate
                                break
                        except Exception:
                            continue

            # Also check built-in extensions
            if not source_dir:
                from tubecli.core.extension_manager import extension_manager
                # Try exact match first, then partial
                ext_obj = extension_manager.get(name)
                if not ext_obj:
                    # Try matching by checking all extensions
                    for ext_name, ext in extension_manager._extensions.items():
                        if name in ext_name.lower().replace(" ", "_"):
                            ext_obj = ext
                            break
                if ext_obj and ext_obj.extension_dir and os.path.isdir(ext_obj.extension_dir):
                    source_dir = ext_obj.extension_dir

            if was_installed and (not source_dir or os.path.realpath(source_dir) == os.path.realpath(ext_dir)):
                # CẬP NHẬT mà tải từ Chợ hỏng: «nguồn cục bộ» là chính bản đang cài (chép đè lên chính nó → SameFileError
                # 500), hoặc không có nguồn nào — khi đó nhánh dưới từng rmtree XOÁ LUÔN bản đang cài. Nói thật: tải
                # hỏng, bản đang có giữ nguyên, thử lại.
                raise HTTPException(
                    502,
                    detail={"message": (f"Could not download '{req.item_name}' from the Market"
                                        + (f" ({dl_error})" if dl_error else "") +
                                        " — the version already installed is kept. Try again in a moment."),
                            "download_failed": True})
            if source_dir:
                print(f"[Market] Copying from local source: {source_dir}")
                # Copy all files from source extension
                SKIP_DIRS = {"__pycache__", ".git", "node_modules"}
                SKIP_EXTS = {".pyc", ".pyo"}
                for root, dirs, filenames in os.walk(source_dir):
                    dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
                    for fname in filenames:
                        if any(fname.endswith(e) for e in SKIP_EXTS):
                            continue
                        src_path = os.path.join(root, fname)
                        rel_path = os.path.relpath(src_path, source_dir)
                        dst_path = os.path.join(ext_dir, rel_path)
                        os.makedirs(os.path.dirname(dst_path), exist_ok=True)
                        shutil.copy2(src_path, dst_path)
            else:
                # No source files available — clean up empty dir and fail
                shutil.rmtree(ext_dir, ignore_errors=True)
                raise HTTPException(
                    500,
                    f"'{req.item_name}' chưa có gói file trên chợ (chỉ có phần mô tả), "
                    "và máy này cũng không có bản nguồn để chép. Người bán cần đăng lại "
                    "extension kèm toàn bộ file, hoặc bổ sung git_url cho sản phẩm."
                )

        # Install pip requirements: from requirements.txt first, then manifest.dependencies
        deps_to_install = []

        # 1. requirements.txt takes priority (specific versions)
        req_file = os.path.join(ext_dir, "requirements.txt")
        if os.path.exists(req_file):
            try:
                subprocess.run(
                    [sys.executable, "-m", "pip", "install", "-r", req_file, "--quiet"],
                    capture_output=True, timeout=180,
                )
            except subprocess.TimeoutExpired:
                print(f"[Market] Warning: pip install -r requirements.txt timed out after 3 minutes. Heavy dependencies might need manual installation.")
            # Read what's in requirements.txt to avoid reinstalling below
            with open(req_file, "r") as f:
                installed_pkgs = {line.strip().split("==")[0].split(">=")[0].split("<=")[0].lower()
                                  for line in f if line.strip() and not line.startswith("#")}
        else:
            installed_pkgs = set()

        # 2. manifest.dependencies — install any not already covered by requirements.txt
        manifest_path = os.path.join(ext_dir, "tubecli-extension.json")
        if os.path.exists(manifest_path):
            try:
                with open(manifest_path, "r", encoding="utf-8-sig") as f:
                    manifest_data = json_lib.load(f)
                for dep in manifest_data.get("dependencies", []):
                    pkg = dep.strip().split("==")[0].split(">=")[0].split("<=")[0].lower()
                    if pkg and pkg not in installed_pkgs:
                        deps_to_install.append(dep.strip())
            except Exception as e:
                print(f"[Market] Could not read manifest for deps: {e}")

        if deps_to_install:
            print(f"[Market] Installing manifest dependencies: {deps_to_install}")
            try:
                subprocess.run(
                    [sys.executable, "-m", "pip", "install", *deps_to_install, "--quiet"],
                    capture_output=True, timeout=180,
                )
            except subprocess.TimeoutExpired:
                print(f"[Market] Warning: pip install for manifest dependencies timed out after 3 minutes.")

        # Register with ExtensionManager and auto-enable
        from tubecli.core.extension_manager import extension_manager
        hot_mount_error = None

        # Cập nhật ĐÈ lên extension đang chạy: nạp nóng thay vì khởi động lại CẢ
        # TubeCLI. Người dùng báo 13/9/2026: "update phiên bản extension thì nó
        # reset cả hệ thống". Nạp nóng không được thì đi tiếp đường cũ bên dưới
        # (vẫn hẹn khởi động lại) — bản cập nhật không bao giờ bị bỏ lửng.
        if was_installed:
            hr_target = extension_manager.get(name) or extension_manager.get(install_id)
            if hr_target is None:
                try:
                    with open(os.path.join(ext_dir, "tubecli-extension.json"), "r", encoding="utf-8-sig") as _mf:
                        hr_target = extension_manager.get(str(json_lib.load(_mf).get("name") or ""))
                except Exception:
                    hr_target = None
            if hr_target is None:
                hr_target = extension_manager.get(os.path.basename(ext_dir))
            if hr_target is None:
                for hr_name, hr_ext in extension_manager._extensions.items():
                    if name in hr_name.lower().replace(" ", "_") or install_id in hr_name:
                        hr_target = hr_ext
                        break
            if hr_target is not None and hr_target.enabled:
                hr_result = extension_manager.hot_reload(hr_target.name)
                if hr_result.get("reloaded"):
                    hr_out = {"status": "success", "type": "extension", "reloaded": True,
                              "restart_required": False, "restarting": False, "restart_seconds": 0,
                              "version": hr_result.get("version"), "reload": hr_result,
                              "message": (f"Extension '{req.item_name}' updated to v{hr_result.get('version')} "
                                          f"and reloaded in place — no restart.")}
                    if hr_result.get("setup_error"):
                        hr_out["setup_error"] = hr_result["setup_error"]
                    return hr_out
                print(f"[Market] Hot reload not possible for {hr_target.name}: "
                      f"{hr_result.get('reason')} — falling back to a restart")

        extension_manager.discover_external_extensions()

        # Auto-enable: try by name, install_id, or partial match
        ext_obj = extension_manager.get(name)
        if not ext_obj:
            ext_obj = extension_manager.get(install_id)
        if not ext_obj:
            # Scan all discovered extensions for a match
            for ext_name, ext in extension_manager._extensions.items():
                if name in ext_name.lower().replace(" ", "_") or install_id in ext_name:
                    ext_obj = ext
                    break
        setup_error = None
        if ext_obj:
            # enable() runs on_enable() only for something not already enabled, and
            # register() runs it only when the saved config already said enabled —
            # so a re-install of an extension whose flag was already on ran NO setup
            # at all. That hook is where extensions register their chat skills
            # (content_studio._register_skill), so the agent's skill list silently
            # stayed behind while the panel worked fine. on_enable is contractually
            # idempotent; run it every install and let the user see any failure.
            if not ext_obj.enabled:
                extension_manager.enable(ext_obj.name)
                print(f"[Market] Auto-enabled extension: {ext_obj.name}")
            else:
                try:
                    ext_obj.on_enable()
                    print(f"[Market] Re-ran setup for already-enabled {ext_obj.name}")
                except Exception as e:
                    setup_error = f"{type(e).__name__}: {e}"
                    print(f"[Market] on_enable failed for {ext_obj.name}: {e}")

        # Hot-mount routes and nodes into running server (no restart needed)
        if ext_obj:
            import sys as _sys

            # IMPORTANT: add extension dir to sys.path BEFORE get_routes()
            # so the extension's local imports (e.g. video_api, video_engine) resolve
            ext_d = getattr(ext_obj, 'extension_dir', None)
            if ext_d and ext_d not in _sys.path:
                _sys.path.insert(0, ext_d)

            hot_mount_error = None
            try:
                from tubecli.api.server import app
                # Make sure declared pip deps are present BEFORE importing the
                # extension's routes — the same step startup does.
                try:
                    extension_manager._ensure_extension_deps(ext_obj)
                except Exception as _de:
                    print(f"[Market] deps check warning: {_de}")
                ext_router = ext_obj.get_routes()
                ext_obj.route_error = None
                if ext_router:
                    # get_routes() may return ONE router or a LIST of routers
                    # (capcut_tts returns [api_router, page_router]). The old
                    # code passed the list straight to include_router, which
                    # raised, was swallowed, and left the freshly installed
                    # extension with no routes until a manual restart — while
                    # the response still said "Refresh page to use".
                    routers = ext_router if isinstance(ext_router, list) else [ext_router]
                    n = 0
                    for r in routers:
                        app.include_router(r)
                        n += len(getattr(r, "routes", []))
                    # A route table added after startup is not seen by the
                    # already-compiled middleware/router stack unless the app's
                    # route cache is invalidated; Starlette handles that on
                    # include_router, but openapi schema is stale — drop it.
                    app.openapi_schema = None
                    print(f"[Market] Hot-mounted {n} routes ({len(routers)} router(s)) for {ext_obj.name}")
                else:
                    print(f"[Market] No routes returned by {ext_obj.name}")
            except Exception as e:
                hot_mount_error = f"{type(e).__name__}: {e}"
                ext_obj.route_error = hot_mount_error
                print(f"[Market] Could not hot-mount routes: {e}")
                import traceback
                traceback.print_exc()

            try:
                nodes = ext_obj.get_nodes()
                if nodes:
                    from tubecli.core.workflow_engine import WorkflowEngine
                    WorkflowEngine.NODE_REGISTRY.update(nodes)
                    print(f"[Market] Registered {len(nodes)} workflow nodes for {ext_obj.name}")
            except Exception as e:
                print(f"[Market] Could not register nodes: {e}")

            # Trigger on_install to create workspace directories
            try:
                ext_obj.on_install()
            except Exception as e:
                print(f"[Market] on_install warning: {e}")

        if hot_mount_error:
            # Files are on disk and the extension is enabled, but its code did
            # not load — say so, instead of "Refresh page to use" followed by a
            # 404 on every URL.
            return {"status": "success", "type": "extension",
                    **_maybe_restart_after_install(was_installed, True, req.auto_restart),
                    "route_error": hot_mount_error,
                    "message": (f"Extension '{req.item_name}' đã cài nhưng KHÔNG nạp được mã: {hot_mount_error}. "
                                f"Thường do thiếu thư viện Python — cài theo thông báo rồi restart TubeCLI.")}
        if setup_error:
            # Cài xong, mã chạy được, nhưng bước thiết lập của chính extension hỏng —
            # đây chính là ca "đã cài mà agent không thấy skill mới".
            return {"status": "success", "type": "extension",
                    **_maybe_restart_after_install(was_installed, True, req.auto_restart),
                    "setup_error": setup_error,
                    "message": (f"Extension '{req.item_name}' đã cài nhưng bước thiết lập của nó lỗi: "
                                f"{setup_error}. Kỹ năng/nút bấm của extension có thể chưa xuất hiện — "
                                f"restart TubeCLI rồi kiểm tra lại.")}
        info = _maybe_restart_after_install(was_installed, False, req.auto_restart)
        if info["restarting"]:
            msg = (f"Extension '{req.item_name}' updated. The server is restarting — "
                   f"the page will come back on its own.")
        elif info["restart_required"]:
            msg = (f"Extension '{req.item_name}' updated, but the server could not restart "
                   f"itself. Run 'systemctl restart tubecli' so the new build takes effect.")
        else:
            msg = f"Extension '{req.item_name}' installed and enabled. Refresh page to use."
        return {"status": "success", "message": msg, "type": "extension", **info}

    elif category == "skill":
        # Save as skill JSON
        import os
        skills_dir = os.path.join(str(DATA_DIR), "skills")
        os.makedirs(skills_dir, exist_ok=True)
        skill_path = os.path.join(skills_dir, f"{install_id}.json")
        with open(skill_path, "w", encoding="utf-8") as f:
            json_lib.dump(item_data, f, indent=2, ensure_ascii=False)
        return {"status": "success", "message": f"Skill '{name}' installed", "type": "skill"}

    elif category == "node":
        # Save as custom node
        import os
        nodes_dir = os.path.join(str(DATA_DIR), "custom_nodes")
        os.makedirs(nodes_dir, exist_ok=True)
        node_path = os.path.join(nodes_dir, f"{install_id}.json")
        with open(node_path, "w", encoding="utf-8") as f:
            json_lib.dump(item_data, f, indent=2, ensure_ascii=False)
        return {"status": "success", "message": f"Node '{name}' installed", "type": "node"}

    elif category == "model3d":
        # Save as workflow
        import os
        wf_dir = os.path.join(str(DATA_DIR), "workflows")
        os.makedirs(wf_dir, exist_ok=True)
        wf_path = os.path.join(wf_dir, f"{install_id}.json")
        with open(wf_path, "w", encoding="utf-8") as f:
            json_lib.dump(item_data, f, indent=2, ensure_ascii=False)
        return {"status": "success", "message": f"3D Model '{name}' installed", "type": "model3d"}

    else:
        raise HTTPException(400, f"Unknown category: {category}")


# ── Reviews ──

@router.get("/items/{public_id}/reviews")
async def get_reviews(public_id: str):
    """Get reviews for an item."""
    return await market_service.get_reviews(public_id)


@router.post("/items/{public_id}/reviews")
async def post_review(public_id: str, req: ReviewRequest, authorization: Optional[str] = Header(None)):
    """Submit a review."""
    token = _get_token(authorization)
    result = await market_service.post_review(token=token, item_id=public_id, rating=req.rating, comment=req.comment)
    if result.get("status") == "error":
        raise HTTPException(400, result.get("message", "Review failed"))
    return result


# ── Danh mục trên máy (21/11/2026) ──

def _installed_map(items) -> dict:
    out = {}
    for it in items:
        pid = str(it.get("public_id") or "")
        if not pid:
            continue
        try:
            out[pid] = _check_item_installed(pid, str(it.get("title") or ""), str(it.get("category") or "extension"))
        except Exception as e:      # noqa: BLE001 — một món lỗi không làm hỏng cả trang
            out[pid] = {"installed": False, "error": str(e)[:120]}
    return out


@router.get("/catalog")
async def get_catalog(wait: int = 0, force: int = 0, installed: int = 1):
    """Toàn bộ danh mục Chợ giữ trên máy — trả NGAY (xem market/catalog.py). wait=1: chờ lượt đồng bộ ngầm rồi trả
    bản mới nhất; force=1: đồng bộ dù danh mục còn mới (sau khi đăng / sửa / gỡ một món). installed=1 kèm trạng thái
    đã cài của từng món (đọc đĩa, chạy trong luồng phụ)."""
    from tubecli.extensions.market import catalog as _cat
    data = await _cat.get(wait=bool(wait), force=bool(force))
    if installed:
        data["installed"] = await asyncio.to_thread(_installed_map, data["items"])
    return {"status": "success", **data}


# ── Categories ──

@router.get("/categories")
async def get_categories():
    """Get categories with item counts and popular tags."""
    return await market_service.get_categories()


# ── User Profile ──

@router.get("/user")
async def get_user_profile(authorization: Optional[str] = Header(None)):
    """Get user marketplace profile."""
    token = _get_token(authorization)
    return await market_service.get_user_profile(token)


@router.post("/user")
async def update_user_profile(req: ProfileUpdateRequest, authorization: Optional[str] = Header(None)):
    """Update user profile."""
    token = _get_token(authorization)
    # Direct proxy to PHP
    import requests as http_requests
    url = f"{market_service.api_base}/user.php"
    headers = {"Authorization": f"Bearer {token}"}
    payload = req.model_dump(exclude_none=True)
    try:
        response = http_requests.post(url, json=payload, headers=headers, timeout=15)
        return response.json()
    except Exception as e:
        raise HTTPException(500, str(e))


@router.post("/user/link-google")
async def link_google(req: GoogleLinkRequest, authorization: Optional[str] = Header(None)):
    """Link Google account to profile."""
    token = _get_token(authorization)
    result = await market_service.link_google(
        token=token, google_id=req.google_id, google_email=req.google_email,
        google_name=req.google_name, google_avatar=req.google_avatar,
    )
    if result.get("status") == "error":
        raise HTTPException(400, result.get("error", "Link failed"))
    return result
