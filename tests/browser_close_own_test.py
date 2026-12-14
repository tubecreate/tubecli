# -*- coding: utf-8 -*-
"""browser_close không cần duyệt cho hồ sơ CHÍNH kết nối mở + youtube_studio_upload (close_after) — 14/12/2026.

User: agent đăng video qua hồ sơ ixBrowser 11434 rồi gọi browser_close → TubeCLI trả link duyệt, hồ sơ bỏ mở tốn RAM.

  A. close_check: không mã kết nối → cần duyệt; hồ sơ không mở → đóng luôn; mở bởi mcp:<chính nó> → đóng luôn;
     mở bởi canvas / content_video / kết nối khác → cần duyệt + lý do; đang chạy script / agent / browser_login /
     youtube_studio_upload → cần duyệt + lý do
  B. claude_connector.call: browser_close của chính kết nối chạy luôn (force=False), kết quả có closed + reason;
     hồ sơ người khác → needs_approval kèm «Not closed yet: …»; chủ duyệt → force=True như cũ
  C. browser_open qua kết nối ghi opened_by=mcp:<grant>; Codex GPT (không grant) vẫn đường cũ; preflight từ chối → lỗi
  D. studio_upload.start: file ngoài thư mục dữ liệu / sai đuôi / privacy / tiêu đề / channel_id → từ chối
  E. lượt tải lên: có link → đóng; close_after=false / hỏng / không link / hồ sơ người khác mở / bản nháp → để mở
     kèm lý do; chạy ẩn → closed; một hồ sơ một lượt
  F. pipeline: video_link_of không bịa link; _live_publish(close=False) không đóng, opened_by đi vào lệnh mở

Chạy:  python tests/browser_close_own_test.py   (exit 0 = pass). Không gọi mạng thật, không đụng data/ thật.
"""
import asyncio
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

PASS = FAIL = 0


def check(name, ok, detail=""):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"[PASS] {name}")
    else:
        FAIL += 1
        print(f"[FAIL] {name} -> {detail}")


TMP = Path(tempfile.mkdtemp(prefix="browser_close_own_test_"))

from tubecli import config  # noqa: E402

config.GLOBAL_SETTINGS_FILE = TMP / "global_settings.json"
config.DATA_DIR = TMP / "data"                      # KHÔNG đụng data/ thật
config.DATA_DIR.mkdir(parents=True, exist_ok=True)

from tubecli.core import account_login as AL  # noqa: E402
from tubecli.core import claude_connector as cc  # noqa: E402
from tubecli.core import studio_upload as SU  # noqa: E402
from tubecli.extensions.browser import routes as br  # noqa: E402
from tubecli.extensions.browser import process_manager as pmod  # noqa: E402
from tubecli.extensions.browser_scripts import group_scripts as gs  # noqa: E402
from tubecli.extensions.codex_gpt import tools as T  # noqa: E402
from tubecli.extensions.content_video import pipeline as PL  # noqa: E402

# ── sổ giả: ai giữ hồ sơ, việc gì đang chạy ──
HOLDERS = {}          # profile → opened_by
RUNNING = set()       # hồ sơ mở ngoài preview (process manager)
SCRIPT_BUSY = set()
INSTANCES = []        # process manager

br.preview_holder = lambda p, reap=True, now=None: (
    {"session_id": "preview_1", "opened_by": HOLDERS[p], "age_sec": 5, "pid": 1, "port": 9, "attach": False}
    if p in HOLDERS else None)
br.is_profile_running = lambda p: p in HOLDERS or p in RUNNING
gs.profile_busy = lambda routes, p: p in SCRIPT_BUSY
pmod.browser_process_manager.list_all = lambda: list(INSTANCES)

STOPS = []
LAUNCHES = []


class Body:
    def __init__(self, d):
        self.d = d


async def fake_stop(req):
    STOPS.append((req.profile, req.force))
    if req.profile in HOLDERS or req.profile in RUNNING:
        HOLDERS.pop(req.profile, None)
        RUNNING.discard(req.profile)
        return {"status": "stopped", "profile": req.profile}
    return {"status": "idle", "profile": req.profile}


class StopReq:
    def __init__(self, profile, force=True):
        self.profile, self.force = profile, force


PREFLIGHT = {}


async def fake_launch_preview(body):
    d = body.d
    LAUNCHES.append(("preview", dict(d)))
    if d["profile"] in PREFLIGHT:
        return {"ok": False, "reason": "busy", "message": PREFLIGHT[d["profile"]]}
    HOLDERS[d["profile"]] = d.get("opened_by") or "canvas"
    return {"status": "launched", "session_id": "preview_1", "port": 9}


async def fake_launch(profile, url):
    LAUNCHES.append(("group", profile))
    HOLDERS[profile] = "canvas"
    return {"status": "launched"}, None


async def fake_exists(profile):
    return profile != "missing"


KIT = {"safe_url": lambda u, required=False: ((u or ""), None), "port_for": lambda p: 9 if p in HOLDERS else None,
       "launch": fake_launch, "exists": fake_exists, "external": lambda t, u: t, "detail": lambda e: str(e),
       "body": Body, "control": None, "stop": fake_stop, "stop_req": StopReq, "running": br.is_profile_running,
       "list": lambda: [], "launch_preview": fake_launch_preview}
T.browser_kit = lambda: KIT


def reset():
    HOLDERS.clear(); RUNNING.clear(); SCRIPT_BUSY.clear(); INSTANCES.clear(); STOPS.clear(); LAUNCHES.clear()
    PREFLIGHT.clear(); AL._JOBS.clear(); SU._JOBS.clear()


async def _yes(*a, **k):
    return True, "", ""


def run(coro):
    return asyncio.run(coro)


def text(res):
    return "".join(c.get("text", "") for c in (res or {}).get("content") or [])


# ════ A. close_check ════
reset()
ok, why = T.close_check("ix_a", None)
check("A1 không mã kết nối → cần duyệt", not ok and "this connection opened" in why, why)
ok, why = T.close_check("ix_a", "g1")
check("A2 hồ sơ không mở → đóng luôn (không có gì để cắt ngang)", ok and "not open" in why, why)
RUNNING.add("ix_a")
ok, why = T.close_check("ix_a", "g1")
check("A3 mở ngoài live view (không biết ai mở) → cần duyệt", not ok and "did not open" in why, why)
reset(); HOLDERS["ix_a"] = "mcp:g1"
ok, why = T.close_check("ix_a", "g1")
check("A4 chính kết nối mở, không việc gì khác → đóng luôn", ok and "this connection opened it" in why, why)
ok, why = T.close_check("ix_a", "g2")
check("A5 kết nối KHÁC mở → cần duyệt", not ok and "another AI connection" in why, why)
HOLDERS["ix_a"] = "canvas"
ok, why = T.close_check("ix_a", "g1")
check("A6 chủ mở trên canvas → cần duyệt", not ok and "the owner" in why, why)
HOLDERS["ix_a"] = "content_video"
ok, why = T.close_check("ix_a", "g1")
check("A7 task Content Video mở → cần duyệt", not ok and "Content Video" in why, why)
HOLDERS["ix_a"] = "mcp:g1"; SCRIPT_BUSY.add("ix_a")
ok, why = T.close_check("ix_a", "g1")
check("A8 script đang chạy trên hồ sơ → cần duyệt", not ok and "script" in why, why)
SCRIPT_BUSY.clear(); INSTANCES.append({"profile": "ix_a", "status": "running"})
ok, why = T.close_check("ix_a", "g1")
check("A9 agent đang chạy trên hồ sơ → cần duyệt", not ok and "agent" in why, why)
INSTANCES.clear()
AL._JOBS["lg_1"] = {"id": "lg_1", "status": "running", "accounts": [{"profile": "ix_a", "status": "running"}]}
ok, why = T.close_check("ix_a", "g1")
check("A10 browser_login đang đăng nhập trên hồ sơ → cần duyệt", not ok and "browser_login" in why, why)
AL._JOBS.clear()
SU._JOBS["yu_1"] = {"id": "yu_1", "status": "running", "profile": "ix_a"}
ok, why = T.close_check("ix_a", "g1")
check("A11 youtube_studio_upload đang chạy → cần duyệt", not ok and "youtube_studio_upload" in why, why)
check("A12 busy_reason bỏ qua chính lượt tải lên đang hỏi", T.busy_reason("ix_a", skip_upload="yu_1") == "")
check("A13 mcp_opener: không grant / bool → rỗng", T.mcp_opener(None) == "" and T.mcp_opener(True) == ""
      and T.mcp_opener(7) == "mcp:7")

# ════ B. claude_connector.call ════
reset(); HOLDERS["ix_lalkeer316-gmail-com_11434"] = "mcp:g1"
out = run(cc.call("browser_close", {"profile": "ix_lalkeer316-gmail-com_11434"}, "write", False, None, grant="g1"))
t = text(out.get("result"))
check("B1 hồ sơ chính kết nối mở → đóng NGAY, không link duyệt", "needs_approval" not in out and STOPS
      and '"closed": true' in t, (out, STOPS))
check("B2 đóng nhẹ (force=False) — không quét-giết Chromium ngoài sổ", STOPS == [("ix_lalkeer316-gmail-com_11434", False)],
      STOPS)
check("B3 kết quả nói lý do", "this connection opened it" in t, t)
reset(); HOLDERS["ix_b"] = "canvas"
out = run(cc.call("browser_close", {"profile": "ix_b"}, "write", False, None, grant="g1"))
na = out.get("needs_approval") or {}
check("B4 hồ sơ chủ mở → needs_approval, KHÔNG đóng", na.get("tool") == "browser_close" and not STOPS, (out, STOPS))
check("B5 link duyệt nói vì sao chưa đóng", "Not closed yet: it was opened by the owner" in na.get("summary", ""), na)
out = run(cc.call("browser_close", {"profile": "ix_b"}, "write", True, None, grant="g1"))
t = text(out.get("result"))
check("B6 chủ duyệt → đóng, dọn triệt để (force=True) như cũ", STOPS == [("ix_b", True)] and '"closed": true' in t
      and "owner approved" in t, (STOPS, t))
reset(); HOLDERS["ix_c"] = "mcp:g1"
out = run(cc.call("browser_close", {"profile": "ix_c"}, "write", False, None, grant=None))
check("B7 cloud cũ không gửi grant → vẫn cần duyệt", "needs_approval" in out and not STOPS, out)
out = run(cc.call("browser_close", {"profile": "ix_c"}, "read", False, None, grant="g1"))
check("B8 kết nối chỉ-đọc vẫn bị chặn", "needs_approval" not in out and out["result"]["isError"] and not STOPS, out)
reset()
out = run(cc.call("browser_close", {"profile": "ix_gone"}, "write", False, None, grant="g1"))
t = text(out.get("result"))
check("B9 hồ sơ không mở → trả lời luôn closed=false + lý do", '"closed": false' in t and "not running" in t, t)
out = run(cc.call("market_install", {"name": "x"}, "write", False, None, grant="g1"))
check("B10 lệnh nguy hiểm khác vẫn cần duyệt", "needs_approval" in out or out.get("result", {}).get("isError"), out)

# ════ C. browser_open ghi người mở ════
reset()
out = run(cc.call("browser_open", {"profile": "ix_d", "url": "https://studio.youtube.com"}, "write", False, None,
                  grant="g1"))
check("C1 browser_open qua kết nối → opened_by mcp:g1", LAUNCHES and LAUNCHES[0][0] == "preview"
      and LAUNCHES[0][1].get("opened_by") == "mcp:g1" and HOLDERS.get("ix_d") == "mcp:g1", LAUNCHES)
out = run(cc.call("browser_close", {"profile": "ix_d"}, "write", False, None, grant="g1"))
check("C2 … rồi browser_close của chính nó → đóng ngay", "needs_approval" not in out and STOPS == [("ix_d", False)],
      (out, STOPS))
reset()
res = run(T.call_tool("browser_open", {"profile": "ix_e"}, None, lambda *a, **k: _yes()))
check("C3 Codex GPT (không grant) → đường cũ group_actions._launch", LAUNCHES == [("group", "ix_e")], LAUNCHES)
reset(); PREFLIGHT["ix_f"] = "Profile is being used by agent X"
out = run(cc.call("browser_open", {"profile": "ix_f"}, "write", False, None, grant="g1"))
check("C4 preflight từ chối → báo lỗi, không nói «Opened»", out["result"]["isError"]
      and "being used by agent X" in text(out["result"]), out)
reset()
out = run(cc.call("browser_goto", {"profile": "ix_g", "url": "https://studio.youtube.com"}, "write", False, None,
                  grant="g1"))
check("C5 browser_goto mở hồ sơ chưa mở → cũng ghi mcp:g1", HOLDERS.get("ix_g") == "mcp:g1", (HOLDERS, LAUNCHES))



# ════ D. studio_upload.start kiểm đầu vào ════
reset()
VID = config.DATA_DIR / "content_studio" / "outputs" / "v1.mp4"
VID.parent.mkdir(parents=True, exist_ok=True)
VID.write_bytes(b"\x00" * 64)
THUMB = config.DATA_DIR / "content_studio" / "thumbs" / "t1.jpg"
THUMB.parent.mkdir(parents=True, exist_ok=True)
THUMB.write_bytes(b"\xff\xd8")
OUTSIDE = TMP / "secret.mp4"
OUTSIDE.write_bytes(b"x")
TXT = config.DATA_DIR / "notes.txt"
TXT.write_text("x")


def refused(**kw):
    base = dict(profile="ix_a", video_path=str(VID), title="Hello", privacy="public", spawn=lambda c: c.close())
    base.update(kw)
    try:
        SU.start(**base)
    except SU.UploadRefused as e:
        return str(e)
    return ""


check("D1 file ngoài thư mục dữ liệu → từ chối", "data folder" in refused(video_path=str(OUTSIDE)))
check("D2 ../ thoát ra ngoài → từ chối", "data folder" in refused(video_path="../secret.mp4"))
check("D3 sai đuôi → từ chối", "must be one of" in refused(video_path=str(TXT)))
check("D4 file không có → từ chối", "not found" in refused(video_path="content_studio/outputs/nope.mp4"))
check("D5 privacy lạ → từ chối", "privacy" in refused(privacy="secret"))
check("D6 tiêu đề trống / > 100 → từ chối", "title" in refused(title="  ") and "100" in refused(title="x" * 101))
check("D7 channel_id sai dạng → từ chối", "channel_id" in refused(channel_id="abc"))
check("D8 thumbnail ngoài thư mục dữ liệu → từ chối", "data folder" in refused(thumbnail_path=str(OUTSIDE)))
check("D9 đường tương đối trong thư mục dữ liệu → nhận",
      refused(video_path="content_studio/outputs/v1.mp4", thumbnail_path="content_studio/thumbs/t1.jpg") == "")
SU._JOBS.clear()


# ════ E. lượt tải lên ════
class Res(dict):
    def __init__(self, variables, success=True, log=""):
        super().__init__(variables)
        self.success, self.log = success, log


STOPPED = []
SU.STOP_PROFILE = lambda p: (STOPPED.append(p), HOLDERS.pop(p, None) is not None)[1]
PLAN = {}


def fake_run(job, state, opener):
    PLAN["opener"] = opener
    PLAN["vars"] = SU._variables(job)
    if PLAN.get("open"):
        HOLDERS.setdefault(job["profile"], opener)     # lượt này mở live view
    state["_say"]("publish", "running", "step 3 upload")
    if PLAN.get("raise"):
        raise RuntimeError("A script is already running")
    return PLAN["res"], PLAN.get("live", True)


SU.RUN_UPLOAD = fake_run


def upload(**kw):
    STOPPED.clear()
    base = dict(profile="ix_a", video_path=str(VID), title="My video", description="d", privacy="unlisted",
                grant="g1")
    base.update(kw)
    job = SU.start(**base, spawn=lambda c: c.close())
    SU._upload(job)
    return job


OKRES = Res({"t2_publish": '{"state": "published", "url": "https://youtu.be/AbCdEf12345"}'})
reset(); PLAN.clear(); PLAN.update(open=True, res=OKRES)
job = upload()
check("E1 có link → published + đóng hồ sơ lượt này mở", job["published"] and job["url"] == "https://youtu.be/AbCdEf12345"
      and job["closed"] and STOPPED == ["ix_a"] and "link was read" in job["close_reason"], SU.summary(job))
check("E2 live view mở với opened_by mcp:g1", PLAN["opener"] == "mcp:g1", PLAN)
check("E3 biến script: privacy UNLISTED, upload_url mặc định, không hẹn giờ",
      PLAN["vars"]["visibility_radio"] == "UNLISTED" and PLAN["vars"]["upload_url"] == "https://www.youtube.com/upload"
      and PLAN["vars"]["schedule"] == "0" and PLAN["vars"]["thumbnail_set"] == "0", PLAN["vars"])
reset(); PLAN.clear(); PLAN.update(open=True, res=OKRES)
job = upload(close_after=False)
check("E4 close_after=false → để mở, nói lý do", job["published"] and not job["closed"] and not STOPPED
      and "close_after is false" in job["close_reason"], SU.summary(job))
reset(); PLAN.clear(); PLAN.update(open=True, res=Res({}, success=False, log="login required"))
job = upload()
check("E5 script hỏng → để mở cho chủ xem, có lỗi", not job["published"] and not job["closed"] and not STOPPED
      and "did not finish" in job["close_reason"] and "login required" in job["error"], SU.summary(job))
reset(); PLAN.clear(); PLAN.update(open=True, res=Res({"t2_publish": '{"state": "published", '
                                                       '"url": "https://support.google.com/youtube?p=upload_videos"}'}))
job = upload()
check("E6 không đọc được link (link trợ giúp) → không báo đã đăng, để mở",
      not job["published"] and not job["closed"] and "no video link" in job["close_reason"]
      and any("UNVERIFIED" in w for w in job["warnings"]), SU.summary(job))
reset(); HOLDERS["ix_a"] = "canvas"; PLAN.clear(); PLAN.update(res=OKRES)
job = upload()
check("E7 hồ sơ chủ đã mở sẵn → đăng xong vẫn để nguyên", job["published"] and not job["closed"] and not STOPPED
      and "opened by the owner" in job["close_reason"], SU.summary(job))
reset(); HOLDERS["ix_a"] = "mcp:g1"; PLAN.clear(); PLAN.update(res=OKRES)
job = upload()
check("E8 hồ sơ chính kết nối mở trước (browser_open) → đóng sau khi đăng", job["closed"] and STOPPED == ["ix_a"],
      SU.summary(job))
reset(); PLAN.clear(); PLAN.update(open=True, res=Res({"t2_publish": '{"state": "draft"}'}))
job = upload()
check("E9 Studio giữ bản NHÁP → lỗi, không đăng, để mở", not job["published"] and "DRAFT" in job["error"]
      and not job["closed"], SU.summary(job))
reset(); PLAN.clear(); PLAN.update(res=OKRES, live=False)
job = upload()
check("E10 chạy ẩn → closed (trình duyệt ẩn tự đóng)", job["closed"] and "hidden" in job["close_reason"] and not STOPPED,
      SU.summary(job))
reset(); PLAN.clear(); PLAN.update(open=True, res=OKRES); SCRIPT_BUSY.add("ix_a")
job = upload()
check("E11 việc khác chạy trên hồ sơ lúc đóng → để mở + lý do", not job["closed"] and "script" in job["close_reason"],
      SU.summary(job))
reset(); PLAN.clear(); PLAN.update(raise_=True, res=OKRES); PLAN["raise"] = True
job = upload()
check("E12 script không chạy được (409) → lỗi, không đụng hồ sơ", "could not run" in job["error"] and not STOPPED
      and not job["closed"], SU.summary(job))
reset()
first = SU.start("ix_a", str(VID), "t", "", "public", spawn=lambda c: c.close())
try:
    SU.start("ix_a", str(VID), "t", "", "public", spawn=lambda c: c.close())
    second = ""
except SU.UploadRefused as e:
    second = str(e)
check("E13 một hồ sơ một lượt", first["id"] in second, second)
s = SU.summary(first)
check("E14 summary không lộ đường dẫn đầy đủ / grant", s["video"] == "v1.mp4" and "grant" not in s, s)
reset()
check("E15 status: chưa có lượt nào → lỗi rõ", "No youtube_studio_upload run" in
      text(run(T.call_tool("youtube_studio_upload_status", {}, None, _yes))), "")
# qua kết nối: công cụ chạy nền, trả id
SU.RUN_UPLOAD = fake_run
reset(); PLAN.clear(); PLAN.update(open=True, res=OKRES)


async def _via_connector():
    out = await cc.call("youtube_studio_upload", {"profile": "ix_a", "video_path": str(VID), "title": "T",
                                                  "privacy": "public"}, "write", False, None, grant="g1")
    job = SU.get()
    await job["_task"]
    st = await cc.call("youtube_studio_upload_status", {"job_id": job["id"]}, "write", False, None, grant="g1")
    return out, st


out, st = run(_via_connector())
check("E16 qua kết nối: không cần duyệt, chạy nền rồi status báo closed", "needs_approval" not in out
      and "started in the background" in text(out["result"]) and '"closed": true' in text(st["result"])
      and '"published": true' in text(st["result"]), (out, st))
reset(); SCRIPT_BUSY.add("ix_a")
out = run(cc.call("youtube_studio_upload", {"profile": "ix_a", "video_path": str(VID), "title": "T",
                                            "privacy": "public"}, "write", False, None, grant="g1"))
check("E17 hồ sơ đang chạy script → từ chối trước khi bắt đầu", out["result"]["isError"]
      and "busy" in text(out["result"]) and not SU._JOBS, out)

# ════ F. pipeline ════
check("F1 video_link_of: link trợ giúp → rỗng",
      PL.video_link_of({"url": "https://support.google.com/youtube?p=upload_videos"}, {}) == ("", ""))
check("F2 video_link_of: id từ biến → youtu.be", PL.video_link_of({"video_id": "AbCdEf12345"}, {})
      == ("AbCdEf12345", "https://youtu.be/AbCdEf12345"))
check("F3 video_link_of: link watch từ bước xác minh",
      PL.video_link_of({}, {"url": "https://www.youtube.com/watch?v=AbCdEf12345"})[0] == "AbCdEf12345")

CALLS = []
_orig = {k: getattr(PL, k) for k in ("_preview_port", "_cdp_port", "_post", "_follow_script_run", "_script_result",
                                    "_close_live")}
PL._preview_port = lambda p: None
PL._cdp_port = lambda p: 9222


def _post(path, payload, timeout=0):
    CALLS.append((path, payload))
    if path.endswith("/preview/launch"):
        return {"status": "launched", "session_id": "preview_9"}
    return {"exec_id": 5}


PL._post = _post
PL._follow_script_run = lambda st, eid: []
PL._script_result = lambda eid, lines, t0: Res({}, success=True)
PL._close_live = lambda st, p, sid="": CALLS.append(("close", p))
st = {"_say": lambda *a: None, "_cancelled": lambda: False}
PL._live_publish(st, "youtube_upload", {"upload_url": "u"}, "ix_a", close=False, opened_by="mcp:g1")
launch = [c for c in CALLS if c[0].endswith("/preview/launch")]
check("F4 _live_publish(close=False) không đóng", ("close", "ix_a") not in CALLS, CALLS)
check("F5 opened_by đi vào lệnh mở live view", launch and launch[0][1].get("opened_by") == "mcp:g1", launch)
CALLS.clear()
PL._live_publish(st, "youtube_upload", {"upload_url": "u"}, "ix_a")
check("F6 mặc định (content_video) vẫn đóng + opened_by content_video", ("close", "ix_a") in CALLS
      and [c for c in CALLS if c[0].endswith("/preview/launch")][0][1]["opened_by"] == "content_video", CALLS)
for k, v in _orig.items():
    setattr(PL, k, v)

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
