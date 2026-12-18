"""Trình duyệt NGOÀI (ixBrowser…) — bản Python của external_browser.cjs.

Hồ sơ giữ chỗ trong browser_profiles/<tên>/config.json mang khối `external`
(công thức gọi API cục bộ của phần mềm kia, do extension nhà cung cấp ghi khi đồng
bộ). Node mở + gắn CDP; Python chỉ cần:
  - kiểm API còn sống trước khi mở (thay cho kiểm nhân ShardX/BAS),
  - đóng hồ sơ khi người dùng bấm Stop — CHỈ khi TubeCLI là bên đã mở nó
    (external_session.json do Node ghi; user chốt 11/12/2026),
  - mô tả nhân cho danh sách hồ sơ (engine_family = nhà cung cấp).

Mọi lời gọi chỉ tới 127.0.0.1 / localhost: config.json là file trên đĩa, không
được biến thành đường gửi request ra ngoài.
"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Any, Optional
from urllib.parse import urlparse

SESSION_FILE = "external_session.json"
_LOOPBACK = {"127.0.0.1", "localhost", "::1"}


def _local():
    try:
        from . import local_browsers as LB
    except ImportError:          # chạy trần (test cũ import thẳng file)
        import local_browsers as LB  # type: ignore
    return LB


def external_of(config: Optional[dict]) -> Optional[dict]:
    """Khối external hợp lệ, hoặc None với hồ sơ ShardX/BAS thường.
    kind «local» (18/12/2026) = trình duyệt GỐC của máy (Chrome, Edge…): không có công thức API, lõi tự chạy nó."""
    ext = (config or {}).get("external") if isinstance(config, dict) else None
    if not isinstance(ext, dict):
        return None
    if ext.get("kind") == "local":
        return ext if ext.get("provider") and ext.get("browser") else None
    if not ext.get("provider") or not isinstance(ext.get("open"), dict) or not ext["open"].get("url"):
        return None
    return ext


def _get_path(obj: Any, dotted: Optional[str]) -> Any:
    if not dotted:
        return obj
    cur = obj
    for k in str(dotted).split("."):
        if isinstance(cur, dict):
            cur = cur.get(k)
        else:
            return None
    return cur


class ExternalBrowserError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _label(ext: dict) -> str:
    return str(ext.get("label") or ext.get("provider") or "external")


def _post(url: str, body: Any, timeout: float) -> dict:
    u = urlparse(url)
    if u.scheme != "http" or (u.hostname or "") not in _LOOPBACK:
        raise ExternalBrowserError("EXTERNAL_BAD_URL", f"Chỉ gọi API trình duyệt ngoài trên máy này, không gọi {u.netloc}.")
    data = json.dumps(body or {}).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST", headers={"Content-Type": "application/json"})
    # Không đi qua proxy hệ thống: đây là cổng cục bộ.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        raise ExternalBrowserError("EXTERNAL_HTTP", f"HTTP {e.code} từ {u.netloc}{u.path}")
    except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as e:
        raise ExternalBrowserError("EXTERNAL_UNREACHABLE",
                                   f"Không kết nối được {u.netloc} — phần mềm chưa mở hoặc chưa bật Local API ({e}).")
    except ValueError:
        raise ExternalBrowserError("EXTERNAL_BAD_RESPONSE", f"Phản hồi không phải JSON từ {u.path}")


def _call(ext: dict, step: dict, timeout: float) -> dict:
    res = _post(step["url"], step.get("body") or {}, timeout)
    ok_path = ext.get("ok_path")
    if ok_path:
        code = _get_path(res, ok_path)
        ok_value = ext.get("ok_value", 0)
        if code != ok_value:
            msg = _get_path(res, ext.get("message_path")) or json.dumps(res)[:200]
            raise ExternalBrowserError("EXTERNAL_API_ERROR", f"{_label(ext)}: {msg} (mã {code})")
    return res


def probe(ext: dict, timeout: float = 4.0) -> Optional[str]:
    """None nếu API cục bộ trả lời được; ngược lại là câu lỗi cho người dùng."""
    if ext.get("kind") == "local":
        if _local().resolve(ext.get("browser")):
            return None
        return f"{_label(ext)} is not installed on this server any more — install it, or use another profile."
    step = ext.get("opened") if isinstance(ext.get("opened"), dict) and ext["opened"].get("url") else None
    try:
        if step:
            _call(ext, step, timeout)
        else:
            # Không có bước "đang mở" thì chỉ cần cổng mở được.
            u = urlparse(ext["open"]["url"])
            import socket
            with socket.create_connection((u.hostname, u.port or 80), timeout=timeout):
                pass
        return None
    except ExternalBrowserError as e:
        return str(e)
    except OSError as e:
        return f"Không kết nối được {_label(ext)}: {e}"


def read_session(profile_dir: str) -> Optional[dict]:
    try:
        with open(os.path.join(profile_dir, SESSION_FILE), "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def clear_session(profile_dir: str) -> None:
    try:
        os.remove(os.path.join(profile_dir, SESSION_FILE))
    except OSError:
        pass


def close_if_ours(profile_dir: str, config: Optional[dict] = None, timeout: float = 30.0) -> bool:
    """Đóng hồ sơ ngoài nếu phiên ghi là TubeCLI mở. Trả True nếu đã gọi đóng thành công."""
    if config is None:
        try:
            with open(os.path.join(profile_dir, "config.json"), "r", encoding="utf-8") as f:
                config = json.load(f)
        except Exception:
            config = {}
    ext = external_of(config)
    sess = read_session(profile_dir)
    if not ext or not sess:
        return False
    if not sess.get("opened_by_tubecli"):
        clear_session(profile_dir)
        return False
    if ext.get("kind") == "local":          # trình duyệt gốc: giết đúng tiến trình ta đã chạy
        try:
            return _local().kill_session(sess, profile_dir)
        finally:
            clear_session(profile_dir)
    close = ext.get("close")
    try:
        if isinstance(close, dict) and close.get("url"):
            _call(ext, close, timeout)
            return True
        return False
    except ExternalBrowserError as e:
        print(f"[external_browser] close {ext.get('provider')} {ext.get('id')} failed: {e}")
        return False
    finally:
        clear_session(profile_dir)


def engine_info(config: Optional[dict]) -> Optional[dict]:
    """Trường engine_* cho danh sách hồ sơ (cùng khuôn sx.profile_engine_info)."""
    ext = external_of(config)
    if not ext:
        return None
    local = _local().describe(ext) if ext.get("kind") == "local" else None
    return {
        "engine_pin": None,
        "engine_family": str(ext.get("provider")),
        "engine_version": (f"{local['label']} {local['version']}".strip() if local else _label(ext)),
        "engine_build": None,
        "engine_installed": local["installed"] if local else True,
        "engine_substituted": False,
        "engine_update_to": None,
        "external": {
            "provider": ext.get("provider"),
            "kind": ext.get("kind") or "api",
            "label": _label(ext),
            "id": str(ext.get("id")),
            "name": ext.get("name") or "",
            "group": ext.get("group") or "",
            "tags": ext.get("tags") or [],
        },
    }
