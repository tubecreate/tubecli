"""Đăng một video lên YouTube qua YouTube Studio trong hồ sơ trình duyệt — công cụ MCP youtube_studio_upload (14/12/2026).

User 14/12/2026: agent claude.ai đăng video qua hồ sơ ixBrowser 11434 bằng ~60 lệnh browser_click/browser_type, xong gọi
browser_close thì bị trả link duyệt — hồ sơ bỏ mở, tốn RAM. Công cụ này chạy ĐÚNG script tải lên của content_video
(«youtube_upload», tự cài bản mẫu nếu thiếu) trong live view của hồ sơ, đọc link video, rồi (close_after, mặc định bật)
tự đóng hồ sơ.

Luật đóng (giống browser_close không cần duyệt — codex_gpt/tools.close_check):
  * chỉ đóng khi ĐỌC ĐƯỢC link video (youtu.be/<id>); script hỏng / không có link → để mở cho chủ xem dừng ở đâu;
  * chỉ đóng hồ sơ do lượt này mở, hay do chính kết nối này mở trước đó (browser_open) — hồ sơ chủ / task khác đang mở
    thì để nguyên;
  * không còn việc nào khác chạy trên hồ sơ.
Kết quả luôn nói «closed» true/false và lý do.

Chạy nền: một lượt tải lên mất vài phút, quá trần ~100 s của tunnel Cloudflare → start() trả id, get() cho tiến độ.
Một hồ sơ chỉ một lượt cùng lúc. File video / ảnh thumbnail phải nằm trong thư mục dữ liệu TubeCLI (data/…) — công cụ
không đẩy file bất kỳ trên máy lên mạng.
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
import threading
import time
import uuid
from typing import Any, Callable, Dict, List, Optional

logger = logging.getLogger("StudioUpload")

PRIVACY = ("public", "unlisted", "private")
VIDEO_EXT = (".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi")
IMAGE_EXT = (".jpg", ".jpeg", ".png", ".webp")
CHANNEL_RE = re.compile(r"UC[A-Za-z0-9_-]{22}")
KEEP_JOBS = 20

_JOBS: Dict[str, Dict[str, Any]] = {}
_LOCK = threading.Lock()

# Móc cho test: chạy lượt tải lên (đồng bộ, trong luồng phụ) và đóng hồ sơ.
RUN_UPLOAD: Optional[Callable[..., Any]] = None
STOP_PROFILE: Optional[Callable[[str], bool]] = None


class UploadRefused(Exception):
    pass


def _data_root() -> str:
    from tubecli import config
    return os.path.realpath(str(config.DATA_DIR))


def _inside(path: str, root: str) -> bool:
    try:
        return os.path.commonpath([os.path.normcase(path), os.path.normcase(root)]) == os.path.normcase(root)
    except ValueError:
        return False


def local_file(raw: Any, exts, what: str) -> str:
    """Đường thật của file trong thư mục dữ liệu TubeCLI, đúng loại — không thì UploadRefused."""
    raw = str(raw or "").strip()
    if not raw:
        raise UploadRefused(f"{what} is required")
    root = _data_root()
    path = os.path.realpath(raw if os.path.isabs(raw) else os.path.join(root, raw))
    if not _inside(path, root):
        raise UploadRefused(f"{what} must be a file inside TubeCLI's data folder ({root})")
    if not path.lower().endswith(tuple(exts)):
        raise UploadRefused(f"{what} must be one of: {', '.join(exts)}")
    if not os.path.isfile(path):
        raise UploadRefused(f"{what} not found: {raw}")
    return path


def running_on(profile: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        return next((j for j in _JOBS.values()
                     if j.get("profile") == profile and j.get("status") in ("queued", "running")), None)


def start(profile: str, video_path: Any, title: Any, description: Any = "", privacy: Any = "",
          channel_id: Any = "", thumbnail_path: Any = "", close_after: bool = True, grant: Any = None,
          spawn: Optional[Callable] = None) -> Dict[str, Any]:
    profile = str(profile or "").strip()
    if not profile or "/" in profile or "\\" in profile or profile.startswith("."):
        raise UploadRefused("profile is required (browser_profiles lists them)")
    video = local_file(video_path, VIDEO_EXT, "video_path")
    title = " ".join(str(title or "").split())
    if not title:
        raise UploadRefused("title is required")
    if len(title) > 100:
        raise UploadRefused("title is longer than YouTube's 100 characters")
    description = str(description or "")
    if len(description) > 5000:
        raise UploadRefused("description is longer than YouTube's 5000 characters")
    privacy = str(privacy or "").strip().lower()
    if privacy not in PRIVACY:
        raise UploadRefused(f"privacy must be one of: {', '.join(PRIVACY)}")
    channel_id = str(channel_id or "").strip()
    if channel_id and not CHANNEL_RE.fullmatch(channel_id):
        raise UploadRefused("channel_id must look like UC… (24 characters) — youtube_channels lists them")
    thumb = local_file(thumbnail_path, IMAGE_EXT, "thumbnail_path") if str(thumbnail_path or "").strip() else ""
    with _LOCK:
        busy = next((j for j in _JOBS.values()
                     if j.get("profile") == profile and j.get("status") in ("queued", "running")), None)
        if busy:
            raise UploadRefused(f"Upload {busy['id']} is still running on \"{profile}\" — follow it with "
                                "youtube_studio_upload_status.")
        job = {"id": "yu_" + uuid.uuid4().hex[:10], "status": "queued", "profile": profile, "video": video,
               "title": title, "description": description, "privacy": privacy, "channel_id": channel_id,
               "thumbnail": thumb, "close_after": bool(close_after), "grant": grant,
               "stage": "queued", "log": [], "started_at": time.time(), "finished_at": 0,
               "published": False, "video_id": "", "url": "", "state": "", "warnings": [], "error": "",
               "closed": False, "close_reason": ""}
        _JOBS[job["id"]] = job
        for old in [j["id"] for j in _JOBS.values() if j.get("status") == "finished"][:-KEEP_JOBS]:
            _JOBS.pop(old, None)
    task = (spawn or asyncio.get_running_loop().create_task)(_run(job))
    job["_task"] = task
    return job


def get(job_id: str = "") -> Dict[str, Any]:
    with _LOCK:
        if job_id:
            job = _JOBS.get(job_id)
        else:
            job = max(_JOBS.values(), key=lambda j: j.get("started_at", 0), default=None)
    if not job:
        raise UploadRefused("No youtube_studio_upload run with that id (runs are kept until TubeCLI restarts)")
    return job


def summary(job: Dict[str, Any]) -> Dict[str, Any]:
    out = {k: job.get(k) for k in ("id", "status", "profile", "title", "privacy", "stage", "published", "video_id",
                                   "url", "state", "error", "close_after", "closed", "close_reason")}
    out["video"] = os.path.basename(str(job.get("video") or ""))
    out["warnings"] = list(job.get("warnings") or [])[:6]
    out["log"] = list(job.get("log") or [])[-8:]
    out["seconds"] = int((job.get("finished_at") or time.time()) - job.get("started_at", time.time()))
    return out


def _say(job: Dict[str, Any]):
    def say(_step, _status, msg):
        msg = " ".join(str(msg or "").split())[:200]
        if msg:
            job["stage"] = msg
            job["log"].append(msg)
            del job["log"][:-40]
    return say


async def _run(job: Dict[str, Any]) -> None:
    job["status"] = "running"
    try:
        await asyncio.to_thread(_upload, job)
    except Exception as e:      # noqa: BLE001
        logger.exception("studio upload %s failed", job.get("id"))
        job["error"] = job.get("error") or f"{e.__class__.__name__}: {str(e)[:400]}"
    finally:
        job["status"] = "finished"
        job["finished_at"] = time.time()


def _holder(profile: str) -> Optional[Dict[str, Any]]:
    try:
        from tubecli.extensions.browser import routes as br
        return br.preview_holder(profile, reap=False)
    except Exception:      # noqa: BLE001
        return None


def _variables(job: Dict[str, Any]) -> Dict[str, str]:
    from tubecli.extensions.content_video import pipeline as PL
    cid = job["channel_id"]
    return {
        "video_path": job["video"],
        "title": job["title"][:100],
        "description": job["description"],
        # ?d=ud mở THẲNG hộp thoại tải lên (thiếu nó script gõ nhầm vào ô tìm kiếm — pipeline._publish_via_script).
        "upload_url": (f"https://studio.youtube.com/channel/{cid}/videos/upload?d=ud" if cid
                       else "https://www.youtube.com/upload"),
        "visibility_radio": PL._STUDIO_RADIO.get(job["privacy"], "PRIVATE"),
        "monetize": "0",
        "schedule": "0", "schedule_date": "", "schedule_time": "", "schedule_epoch": "",
        "thumbnail_path": job["thumbnail"],
        "thumbnail_set": "1" if job["thumbnail"] else "0",
    }


def _default_run(job: Dict[str, Any], state: Dict[str, Any], opener: str):
    """(kết quả script, chạy trong live view?) — live view trước, không lên được thì chạy ẩn như content_video."""
    from tubecli.extensions.content_video import pipeline as PL
    slug = PL.DEFAULTS["publish_script"]
    if PL.ensure_upload_script(slug):
        state["_say"]("publish", "running", f"installed the default upload script “{slug}”")
    PL.ensure_thumbnail_branch(slug)
    variables = _variables(job)
    res = PL._live_publish(state, slug, variables, job["profile"], close=False, opened_by=opener)
    if res is not None:
        return res, True
    from tubecli.extensions.browser_scripts.script_routes import run_script_sync
    state["_say"]("publish", "running", f"uploading in a hidden browser as “{job['profile']}”")
    return run_script_sync(slug, variables=variables, profile=job["profile"], headless=True,
                           timeout=PL.PUBLISH_SCRIPT_TIMEOUT), False


def _default_stop(profile: str) -> bool:
    from tubecli.extensions.content_video import pipeline as PL
    res = PL._post("/api/v1/browser/stop", {"profile": profile, "force": False}, timeout=60) or {}
    return str(res.get("status") or "") == "stopped"


def _upload(job: Dict[str, Any]) -> None:
    from tubecli.extensions.codex_gpt import tools as T
    from tubecli.extensions.content_video import pipeline as PL

    profile = job["profile"]
    opener = T.mcp_opener(job.get("grant")) or "mcp"
    before = _holder(profile)
    state: Dict[str, Any] = {"_say": _say(job), "_cancelled": lambda: False, "warnings": []}
    job["stage"] = "opening YouTube Studio"
    run = RUN_UPLOAD or _default_run
    try:
        res, live = run(job, state, opener)
    except Exception as e:      # noqa: BLE001
        job["error"] = f"The upload script could not run: {str(e)[:300]}"
        job["close_reason"] = "the upload did not run — the profile was left as it was"
        return
    ok = bool(getattr(res, "success", False))
    vid = url = ""
    if ok:
        try:
            verdict = PL._publish_verdict(state, res)
            vid, url = PL.video_link_of(res, verdict)
            job["state"] = str(verdict.get("state") or "")
        except RuntimeError as e:          # Studio giữ bản NHÁP: không có gì được đăng
            ok = False
            job["error"] = str(e)[:600]
    else:
        tail = (getattr(res, "log", "") or "")[-300:].strip()
        job["error"] = "The upload script did not finish" + (f" — {tail}" if tail else "") + \
                       ". Check the profile is signed in to YouTube."
    job["warnings"] = list(state.get("warnings") or [])[:6]
    job["published"] = ok and bool(vid)
    job["video_id"], job["url"] = vid, url
    if ok and not vid:
        job["warnings"].append("UNVERIFIED: YouTube Studio finished but no video link (youtu.be/<id>) could be read — "
                               "check the channel before counting it as published.")
    job["stage"] = "published" if job["published"] else ("finished without a video link" if ok else "failed")

    # ·· đóng hồ sơ ··
    if not live:
        job["closed"] = True
        job["close_reason"] = "the upload ran in a hidden browser, which closes by itself"
        return
    if not job["close_after"]:
        job["close_reason"] = "close_after is false — the profile stays open"
        return
    if not ok:
        job["close_reason"] = "the upload did not finish — left open so you can see where it stopped"
        return
    if not vid:
        job["close_reason"] = "no video link could be read — left open so you can check YouTube Studio"
        return
    mine = before is None or before.get("opened_by") == opener
    if not mine:
        job["close_reason"] = (f"it was already open (opened by {T._opener_label(before.get('opened_by'))}) "
                               "before this upload — left open")
        return
    busy = T.busy_reason(profile, skip_upload=job["id"])
    if busy:
        job["close_reason"] = f"left open: {busy}"
        return
    try:
        job["closed"] = bool((STOP_PROFILE or _default_stop)(profile))
        job["close_reason"] = ("closed after the video link was read" if job["closed"]
                               else "the profile was no longer open")
    except Exception as e:      # noqa: BLE001
        job["close_reason"] = f"could not close it: {str(e)[:200]}"
