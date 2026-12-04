# -*- coding: utf-8 -*-
"""Auth Manager: nhiều token làm mới CÙNG LÚC không được đè mất token của nhau.

Chạy:  python tests/auth_manager_refresh_race_test.py      (mã thoát 0 = đạt)

Vì sao (user 4/12/2026, tuan4: «nhiều kênh mà sao chỉ có 2 kênh đó?»): youtube_channels hỏi mọi tài khoản song song,
mỗi token hết hạn tự làm mới rồi ghi auth_manager.json. Trước đây (1) mọi lượt ghi dùng chung «auth_manager.json.tmp»
→ WinError 32 / 5 trên Windows; (2) _load() của luồng này thay dữ liệu trong RAM giữa lúc luồng kia đang sửa token
cũ → token vừa làm mới bị lưu đè bằng bản cũ ⇒ lần sau Google trả 401, tài khoản báo «cấp quyền lại».

Cách ly: tệp tạm, Google giả (requests.post bị thay) — không mạng, không đụng token thật.
"""
import json
import os
import sys
import tempfile
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass
TMP = tempfile.mkdtemp(prefix="am_race_")

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"[PASS] {name}")
    else:
        failed += 1
        print(f"[FAIL] {name}  {str(detail)[:300]}")


import requests  # noqa: E402
from tubecli.core import private_file as PF  # noqa: E402
from tubecli.extensions.auth_manager import extension as E  # noqa: E402

DATA = os.path.join(TMP, "auth_manager.json")
am = E.AuthManager(data_file=DATA)
N = 12
past = (datetime.now() - timedelta(hours=2)).isoformat()
am._data["credentials"]["cred_g"] = {"provider": "google", "name": "Google", "client_id": "cid", "client_secret": "sec",
                                     "scopes": ["youtube"], "created_at": past}
for i in range(N):
    am._data["tokens"][f"tok{i:02d}"] = {"credential_id": "cred_g", "access_token": f"old-{i}",
                                         "refresh_token": f"rt-{i}", "expires_at": past, "scopes": ["youtube"]}
am._save()


class _Resp:
    status_code = 200

    def __init__(self, rt):
        self._rt = rt

    def json(self):
        return {"access_token": "new-" + self._rt.split("-")[1], "expires_in": 3600}


def fake_post(url, data=None, json=None, timeout=None):     # noqa: A002 — chữ ký giống requests.post
    time.sleep(0.02)                                      # Google mất chút thời gian → các luồng chồng lên nhau
    return _Resp((data or json)["refresh_token"])


requests.post = fake_post

# ── A. 12 token làm mới song song ─────────────────────────────────────────────
results, start = {}, threading.Barrier(N)


def worker(i):
    start.wait()
    results[i] = am.get_active_token(f"tok{i:02d}")


threads = [threading.Thread(target=worker, args=(i,)) for i in range(N)]
for t in threads:
    t.start()
for t in threads:
    t.join()

check("A1 mọi luồng nhận access token MỚI", all(results.get(i) == f"new-{i}" for i in range(N)), results)
disk = json.load(open(DATA, encoding="utf-8"))["tokens"]
lost = [k for k, v in disk.items() if not str(v.get("access_token")).startswith("new-")]
check("A2 tệp trên đĩa giữ ĐỦ 12 token mới (không lượt nào bị đè mất)", not lost, lost)
check("A3 hạn mới ở tương lai cho mọi token",
      all(datetime.fromisoformat(v["expires_at"]) > datetime.now() for v in disk.values()))
check("A4 không còn tệp tạm", not [p for p in os.listdir(TMP) if p.endswith(".tmp")], os.listdir(TMP))
check("A5 credential vẫn còn nguyên", json.load(open(DATA, encoding="utf-8"))["credentials"]["cred_g"]["client_id"] == "cid")

# ── B. token bị xoá trong lúc đang làm mới ────────────────────────────────────
am._data["tokens"]["tokX"] = {"credential_id": "cred_g", "access_token": "old-x", "refresh_token": "rt-x",
                              "expires_at": past, "scopes": ["youtube"]}
am._save()


def post_then_remove(url, data=None, json=None, timeout=None):  # noqa: A002
    with E._file_lock:
        am._load()
        am._data["tokens"].pop("tokX", None)
        am._save()
    return _Resp("rt-x")


requests.post = post_then_remove
r = am.refresh_token("tokX")
check("B1 token bị xoá giữa chừng → báo lỗi, không hồi sinh token", r["status"] == "error"
      and "tokX" not in json.load(open(DATA, encoding="utf-8"))["tokens"], r)

# ── C. os.replace bị Windows khoá tạm thời → thử lại ──────────────────────────
real_replace, fails = os.replace, {"n": 0}


def flaky_replace(src, dst):
    if fails["n"] < 3:
        fails["n"] += 1
        raise PermissionError(5, "Access is denied")
    return real_replace(src, dst)


PF.os.replace = flaky_replace
try:
    target = Path(TMP) / "flaky.json"
    PF.write_json_private(target, {"ok": 1})
    check("C1 bị từ chối 3 lần rồi ghi được", json.load(open(target, encoding="utf-8")) == {"ok": 1} and fails["n"] == 3)
    fails["n"] = -10 ** 6                                   # luôn bị từ chối
    try:
        PF.write_json_private(target, {"ok": 2})
        check("C2 bị từ chối mãi → báo lỗi", False, "no error")
    except PermissionError:
        check("C2 bị từ chối mãi → báo lỗi, tệp cũ còn nguyên, không sót tệp tạm",
              json.load(open(target, encoding="utf-8")) == {"ok": 1}
              and not [p for p in os.listdir(TMP) if p.endswith(".tmp")], os.listdir(TMP))
finally:
    PF.os.replace = real_replace

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
