"""Đổi tên mục Chợ không được làm máy cài đôi / mất cập nhật (13/12/2026).

Chạy:  python tests/market_display_title_test.py      (mã thoát 0 = đạt)

Vì sao: 22/11/2026 đổi title mục Chợ «Android Window» → «Android Phones» làm lõi cài bản cập nhật vào thư mục MỚI
android_phones (thư mục = tên mục Chợ) trong khi android_window vẫn chạy. User 13/12: «update lõi mới luôn đổi tên
trên chợ». Nay: Chợ có display_title (tên hiển thị) — title giữ làm khoá; lõi cài đè vào thư mục đang cài sẵn, dò cập
nhật khớp cả display_title / display_name; trang Chợ trên máy hiện display_title.

Cách ly: DATA_DIR tạm; Chợ (market_service) và extension_manager đều giả — không mạng, không nạp extension thật.
"""
import asyncio
import base64
import gzip
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
TMP = os.path.realpath(tempfile.mkdtemp(prefix="mkt_dt_"))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"[PASS] {name}")
    else:
        failed += 1
        print(f"[FAIL] {name}  {str(detail)[:400]}")


from tubecli import config  # noqa: E402
from tubecli.extensions.market import routes as MR  # noqa: E402
from tubecli.extensions.market.market_service import market_service  # noqa: E402
from tubecli.core.extension_manager import extension_manager  # noqa: E402

config.EXTENSIONS_EXTERNAL_DIR = Path(TMP) / "extensions_external"     # route đọc lại mỗi lần gọi
EXT = Path(str(config.EXTENSIONS_EXTERNAL_DIR))
check("0 thư mục extension ở chỗ tạm", str(EXT).startswith(TMP), EXT)
OLD = EXT / "android_window"
OLD.mkdir(parents=True, exist_ok=True)
MANIFEST = {"name": "android_window", "display_name": "Android Phones", "version": "2026.12.06.160000",
            "entry": "extension.py"}
(OLD / "tubecli-extension.json").write_text(json.dumps(MANIFEST), encoding="utf-8")
(OLD / "extension.py").write_text("# old\n", encoding="utf-8")

# ── A. nhận ra đã cài dù tên mục Chợ khác tên thư mục ───────────────────────
c = MR._check_item_installed("and_wn", "Android Phones", "extension")
check("A1 «Android Phones» = android_window đã cài (theo display_name)", c["installed"] and
      os.path.realpath(c["path"]) == os.path.realpath(str(OLD)), c)
c = MR._check_item_installed("and_wn", "Android Window", "extension")
check("A2 title cũ vẫn khớp", c["installed"] and os.path.realpath(c["path"]) == os.path.realpath(str(OLD)), c)

# ── B. dò cập nhật ──────────────────────────────────────────────────────────
MARKET = []


async def fake_list(category="extension", limit=100, **kw):
    return {"data": MARKET}

market_service.list_items = fake_list
MARKET[:] = [{"public_id": "and_wn", "title": "Android Window", "display_title": "Android Phones",
              "version": "2026.12.13.160000"}]
r = asyncio.run(MR.check_updates())
check("B1 title = khoá cũ ⇒ có cập nhật", [u["public_id"] for u in r["updates"]] == ["and_wn"], r)
MARKET[:] = [{"public_id": "and_wn", "title": "Android Phones", "version": "2026.12.13.160000"}]
r = asyncio.run(MR.check_updates())
check("B2 title đã đổi thành tên hiển thị ⇒ vẫn khớp nhờ display_name", [u["public_id"] for u in r["updates"]] == ["and_wn"]
      and r["updates"][0]["name"] == "android_window", r)
MARKET[:] = [{"public_id": "and_wn", "title": "Something Else", "display_title": "android_window",
              "version": "2026.12.13.160000"}]
r = asyncio.run(MR.check_updates())
check("B3 display_title khớp manifest name", [u["public_id"] for u in r["updates"]] == ["and_wn"], r)
MARKET[:] = [{"public_id": "and_wn", "title": "Android Window", "version": "2026.12.06.160000"}]
r = asyncio.run(MR.check_updates())
check("B4 cùng phiên bản ⇒ không báo", r["updates"] == [], r)

# ── C. cài đè vào ĐÚNG thư mục đang cài ───────────────────────────────────────
reloaded = []


class FakeExt:
    def __init__(self, name):
        self.name, self.enabled = name, True


extension_manager.get = lambda n: FakeExt(n) if n == "android_window" else None
extension_manager.hot_reload = lambda n, app=None: (reloaded.append(n), {"reloaded": True, "version": "new"})[1]
new_manifest = dict(MANIFEST, version="2026.12.13.160000")
inner = json.dumps({"files": [{"path": "tubecli-extension.json", "content": json.dumps(new_manifest)},
                              {"path": "extension.py", "content": "# new\n"}]})
pack = json.dumps({"format": "gzip+b64", "name": "Android Phones", "version": "2026.12.13.160000",
                   "data": base64.b64encode(gzip.compress(inner.encode())).decode()})
req = MR.MarketInstallRequest(item_data=pack, item_name="Android Phones", category="extension", force_update=True)
out = asyncio.run(MR.install_from_market("and_wn", req))
check("C1 không tạo thư mục android_phones", not (EXT / "android_phones").exists(), sorted(os.listdir(EXT)))
check("C2 ghi đè android_window", (OLD / "extension.py").read_text(encoding="utf-8") == "# new\n"
      and json.loads((OLD / "tubecli-extension.json").read_text(encoding="utf-8"))["version"] == "2026.12.13.160000")
check("C3 nạp nóng đúng extension (theo manifest name)", reloaded == ["android_window"] and out.get("reloaded"), (reloaded, out))

# ── D. trang Chợ trên máy hiện tên hiển thị ───────────────────────────────────
js = (ROOT / "tubecli" / "extensions" / "webui" / "static" / "market.js").read_text(encoding="utf-8")
check("D1 thẻ + chi tiết dùng display_title", js.count("item.display_title || item.title") >= 3)

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
