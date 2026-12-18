"""Trình duyệt GỐC cài trên máy (Chrome, Edge, Brave, Vivaldi, Chromium) làm «nhân» cho hồ sơ TubeCLI — 18/12/2026.

User 18/12/2026: «thêm tính năng đồng bộ cả các trình duyệt gốc vào browser như chrome edge firefox brave» → chốt «làm mới,
không cần chép profile đang chạy, mở mới chọn trình duyệt gốc». Hồ sơ mới chọn nhân «Google Chrome» (thay vì ShardX/BAS):
TubeCLI chạy CHÍNH chrome.exe của máy với thư mục dữ liệu riêng nằm trong hồ sơ (<hồ sơ>/local_browser_data) kèm
--remote-debugging-port, rồi gắn CDP như hồ sơ ixBrowser (móc «trình duyệt ngoài», external_browser.cjs, kind «local»).

Không đụng hồ sơ Chrome/Edge thật của người dùng. Không giả vân tay (đây là trình duyệt thật của máy).
Firefox không có: Firefox đã bỏ CDP, Playwright không gắn được vào Firefox thật.

AN TOÀN: đường dẫn file chạy CHỈ lấy từ local_browsers.json (chỗ cài chuẩn), không bao giờ từ config.json của hồ sơ —
ai sửa được file cấu hình cũng không biến được lõi thành công cụ chạy chương trình bất kỳ.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
CATALOG = os.path.join(HERE, "local_browsers.json")
DATA_DIR_NAME = "local_browser_data"          # thư mục dữ liệu Chrome trong hồ sơ TubeCLI
KIND = "local"
_VERSION_DIR = re.compile(r"^\d+\.\d+\.\d+\.\d+$")

# Móc cho test.
PLATFORM: Optional[str] = None
EXISTS = os.path.isfile



def _platform() -> str:
    p = PLATFORM or sys.platform
    if p.startswith("win"):
        return "win32"
    if p == "darwin":
        return "darwin"
    return "linux"


def catalog() -> List[Dict[str, Any]]:
    with open(CATALOG, "r", encoding="utf-8") as f:
        return [b for b in (json.load(f).get("browsers") or []) if isinstance(b, dict) and b.get("id")]


def _expand(p: str) -> str:
    if _platform() == "win32":
        # %ProgramFiles(x86)% — os.path.expandvars trên Windows hiểu dạng %VAR%; biến thiếu thì để nguyên (bỏ qua sau).
        out = os.path.expandvars(p)
    else:
        out = os.path.expanduser(p)
    return out


def _version(exe: str) -> str:
    """Phiên bản đọc rẻ, không chạy trình duyệt khi tránh được: Windows = thư mục số cạnh file chạy; macOS = Info.plist."""
    plat = _platform()
    try:
        if plat == "win32":
            d = os.path.dirname(exe)
            vers = [n for n in os.listdir(d) if _VERSION_DIR.match(n) and os.path.isdir(os.path.join(d, n))]
            if vers:
                return max(vers, key=lambda v: tuple(int(x) for x in v.split(".")))
            return ""
        if plat == "darwin":
            import plistlib
            plist = os.path.join(exe.split(".app/")[0] + ".app", "Contents", "Info.plist")
            with open(plist, "rb") as f:
                return str(plistlib.load(f).get("CFBundleShortVersionString") or "")
        out = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=10).stdout
        m = re.search(r"(\d+\.\d+\.\d+\.\d+)", out or "")
        return m.group(1) if m else ""
    except Exception:      # noqa: BLE001 — không biết phiên bản thì vẫn dùng được
        return ""


def resolve(browser_id: str, with_version: bool = False) -> Optional[Dict[str, str]]:
    """{id, label, exe[, version]} của trình duyệt `browser_id` đã cài, hay None."""
    plat = _platform()
    for b in catalog():
        if b["id"] != str(browser_id or ""):
            continue
        for cand in b.get(plat) or []:
            exe = _expand(str(cand))
            if "%" in exe:
                continue                          # biến môi trường không có trên máy này
            if EXISTS(exe):
                out = {"id": b["id"], "label": str(b.get("label") or b["id"]), "exe": exe}
                if with_version:
                    out["version"] = _version(exe)
                return out
        return None
    return None


def detect() -> List[Dict[str, str]]:
    """Mọi trình duyệt gốc dùng được trên máy: [{id, label, version}] (không lộ đường dẫn ra API)."""
    out = []
    for b in catalog():
        hit = resolve(b["id"], with_version=True)
        if hit:
            out.append({"id": hit["id"], "label": hit["label"], "version": hit.get("version") or ""})
    return out


def is_local(ext: Optional[dict]) -> bool:
    return isinstance(ext, dict) and ext.get("kind") == KIND and bool(ext.get("browser"))


def external_block(browser_id: str, profile_name: str) -> Dict[str, Any]:
    """Khối `external` ghi vào config.json khi tạo hồ sơ nhân trình duyệt gốc."""
    hit = resolve(browser_id)
    if not hit:
        raise ValueError(f"{browser_id} is not installed on this server")
    return {"provider": hit["id"], "kind": KIND, "browser": hit["id"], "label": hit["label"],
            "id": str(profile_name), "name": ""}      # name rỗng: thẻ hồ sơ khỏi hiện tên hồ sơ lần nữa


def proxy_problem(proxy: Any) -> Optional[str]:
    """Trình duyệt gốc nhận proxy qua --proxy-server: không đăng nhập được. Có user:pass → câu từ chối; ổn → None."""
    raw = str(proxy or "").strip()
    if not raw:
        return None
    u = urlparse(raw if "://" in raw else "http://" + raw)
    if u.username or u.password:
        return ("A proxy with a username and password does not work with a browser installed on the server yet "
                "(Chrome cannot sign in to a proxy by itself). Use a proxy without a password, or a ShardX / BAS profile.")
    if u.scheme not in ("http", "https", "socks5", "socks4"):
        return f"Proxy type {u.scheme} is not supported — use http://, https:// or socks5://"
    if not u.hostname or not u.port:
        return "The proxy needs a host and a port, e.g. socks5://1.2.3.4:1080"
    return None


def describe(ext: dict) -> Dict[str, Any]:
    """Nhãn cho danh sách hồ sơ: «Google Chrome 159.0.8154.108», cài hay chưa."""
    hit = resolve(ext.get("browser"), with_version=True)
    label = str(ext.get("label") or ext.get("browser"))
    return {"label": label, "version": (hit or {}).get("version") or "", "installed": bool(hit)}


def cdp_close(data_dir: str, timeout: float = 4.0) -> bool:
    """Gửi CDP Browser.close tới trình duyệt chạy trên data_dir (cổng + đường ws đọc từ DevToolsActivePort) — Chrome thoát
    êm, ghi exit_type Normal. True = đã gửi được."""
    try:
        with open(os.path.join(data_dir, "DevToolsActivePort"), encoding="utf-8") as f:
            lines = f.read().split()
        port, ws_path = int(lines[0]), lines[1]
        if not (0 < port < 65536 and ws_path.startswith("/devtools/browser/")):
            return False
        from websockets.sync.client import connect
        with connect(f"ws://127.0.0.1:{port}{ws_path}", open_timeout=timeout, close_timeout=1,
                     max_size=None) as ws:
            ws.send(json.dumps({"id": 1, "method": "Browser.close"}))
            try:
                ws.recv(timeout=timeout)
            except Exception:      # noqa: BLE001 — trình duyệt đóng luôn kết nối là chuyện thường
                pass
        return True
    except Exception:      # noqa: BLE001 — chưa có cổng / không nối được → để đường cưỡng bức lo
        return False


CDP_CLOSE = cdp_close          # test thay được


def kill_session(sess: Optional[dict], profile_dir: str) -> bool:
    """Đóng trình duyệt gốc TubeCLI đã mở cho hồ sơ này: pid ghi trong phiên, và CHỈ khi tiến trình đó còn đúng là trình
    duyệt chạy trên thư mục dữ liệu của hồ sơ (pid có thể đã bị hệ điều hành cấp lại cho chương trình khác)."""
    pid = (sess or {}).get("pid_browser")
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        import psutil
        p = psutil.Process(pid)
        data_dir = os.path.normcase(os.path.realpath(os.path.join(profile_dir, DATA_DIR_NAME)))
        cmd = " ".join(p.cmdline() or [])
        if data_dir not in os.path.normcase(cmd):
            return False
        procs = p.children(recursive=True) + [p]
        # Đóng ÊM trước bằng CDP Browser.close. terminate() trên Windows là tắt cưỡng bức → Chrome ghi «thoát không sạch»
        # và lần mở sau hiện «Restore pages?» ngay trên màn hình người dùng. (taskkill không /F thì Chrome lờ đi — đã thử.)
        if CDP_CLOSE(os.path.join(profile_dir, DATA_DIR_NAME)):
            try:
                psutil.wait_procs([p], timeout=6)
            except Exception:      # noqa: BLE001
                pass
        for q in procs:
            try:
                q.terminate()
            except psutil.Error:
                pass
        _gone, alive = psutil.wait_procs(procs, timeout=5)
        for q in alive:
            try:
                q.kill()
            except psutil.Error:
                pass
        return True
    except Exception:      # noqa: BLE001 — đã thoát / không có quyền
        return False
