"""
Codex — FastAPI routes.

Exposes two routers (Extension.get_routes returns both):
  * ui_router  — no prefix, serves /codex and its static assets
  * router     — /api/v1/codex/... task board API
"""
import asyncio
import logging
import mimetypes
import os
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, StreamingResponse
from pydantic import BaseModel

from tubecli.extensions.codex.manager import ALL_STATES, codex_manager

logger = logging.getLogger("Codex")

_EXT_DIR = os.path.dirname(os.path.abspath(__file__))
_STATIC_DIR = os.path.join(_EXT_DIR, "static")

_MEDIA_TYPES = {
    ".css": "text/css",
    ".js": "application/javascript",
    ".html": "text/html",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
}
_NO_CACHE = {"Cache-Control": "no-cache, no-store, must-revalidate"}


def _static(filepath: str, media: str, request: Request):
    """File tĩnh của bảng: ETag theo mtime+size, `no-cache` = trình duyệt hỏi lại rồi nhận 304 khi chưa đổi.
    Bản trước `no-store`: 119 KB JS + 40 KB CSS + 29 KB HTML tải lại mỗi lần mở (25/9/2026)."""
    st = os.stat(filepath)
    etag = f'W/"{int(st.st_mtime)}-{st.st_size}"'
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return FileResponse(filepath, media_type=media, headers=headers)


# ── UI router ────────────────────────────────────────────────────────

ui_router = APIRouter(tags=["codex-ui"])


@ui_router.get("/codex")
async def serve_codex_ui(request: Request):
    """Serve the task board page — JS/CSS gắn `?v=<bản lõi>` để mọi lớp đệm (trình duyệt, biên tunnel) lấy bản mới
    ngay sau khi cập nhật lõi. User 26/9/2026: đã lên .159 mà bảng vẫn mở ở tab cũ vì còn giữ codex.js cũ."""
    return _stamped_html(os.path.join(_STATIC_DIR, "codex.html"), request)


@ui_router.get("/taskboard")
async def serve_taskboard_ui(request: Request):
    """Tên dễ nhớ của bảng việc — cùng trang với /codex."""
    return _stamped_html(os.path.join(_STATIC_DIR, "codex.html"), request)


@ui_router.get("/taskboard/live")
async def serve_taskboard_live(request: Request):
    """«Xem live» CHUNG của bảng việc (11/10/2026 — user: «live view là trang chung task board luôn chứ không phải từng
    bài», «link kiểu …/taskboard/live»): mọi task đang chạy, lưới ảnh / clip từng cảnh, hàng đợi, vừa xong / vừa lỗi."""
    return _stamped_html(os.path.join(_STATIC_DIR, "live.html"), request)


def _stamped_html(path: str, request: Request):
    """HTML của bảng với `src="/codex/codex.js?v=<bản>"`, `href="/codex/codex.css?v=<bản>"` (trang live: cả live.js /
    live.css); ETag kể cả bản lõi."""
    from tubecli import __version__ as _ver
    st = os.stat(path)
    etag = f'W/"{int(st.st_mtime)}-{st.st_size}-{_ver}"'
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    with open(path, "r", encoding="utf-8") as f:
        html = f.read()
    html = (html.replace('src="/codex/codex.js"', f'src="/codex/codex.js?v={_ver}"')
                .replace('href="/codex/codex.css"', f'href="/codex/codex.css?v={_ver}"')
                .replace('src="/codex/live.js"', f'src="/codex/live.js?v={_ver}"')
                .replace('href="/codex/live.css"', f'href="/codex/live.css?v={_ver}"'))
    return Response(html, media_type="text/html", headers=headers)


@ui_router.get("/codex/{filename:path}")
async def serve_codex_static(filename: str, request: Request):
    """Serve the board's static assets."""
    filepath = os.path.normpath(os.path.join(_STATIC_DIR, filename))
    if not filepath.startswith(_STATIC_DIR) or not os.path.isfile(filepath):
        raise HTTPException(404, "File not found")
    ext = os.path.splitext(filename)[1].lower()
    media = _MEDIA_TYPES.get(ext) or mimetypes.guess_type(filepath)[0] or "application/octet-stream"
    return _static(filepath, media, request)


# ── API router ───────────────────────────────────────────────────────

router = APIRouter(prefix="/api/v1/codex", tags=["codex"])

_worker_started = False


@router.on_event("startup")
async def _boot_codex_worker():
    """Start the queue worker once, on the server's event loop."""
    global _worker_started
    if _worker_started:
        return
    try:
        from tubecli.extensions.codex.worker import codex_worker

        codex_worker.start()
        _worker_started = True
    except Exception as e:
        logger.error(f"[Codex] Failed to start worker: {e}")


@router.on_event("shutdown")
async def _stop_codex_worker():
    global _worker_started
    try:
        from tubecli.extensions.codex.worker import codex_worker

        codex_worker.stop()
    except Exception:
        pass
    _worker_started = False


# ── Request models ───────────────────────────────────────────────────

class CreateTaskRequest(BaseModel):
    goal: str
    title: str = ""
    assignee_type: str = "agent"
    assignee_id: str = ""
    assignee_name: str = ""
    skill_name: str = ""
    approval_required: Optional[bool] = None
    priority: int = 0
    created_by: str = "user"
    origin: Optional[Dict[str, Any]] = None
    # "Đưa vào hàng đợi": vào backlog, chờ tới lượt trong làn `lane`.
    lane: str = ""
    hold: bool = False


class UpdateTaskRequest(BaseModel):
    title: Optional[str] = None
    goal: Optional[str] = None
    priority: Optional[int] = None
    assignee_type: Optional[str] = None
    assignee_id: Optional[str] = None
    assignee_name: Optional[str] = None


class DecisionRequest(BaseModel):
    actor: str = "user"
    note: str = ""


class ReviewRequest(BaseModel):
    accepted: bool
    actor: str = "user"
    feedback: str = ""


class CommandRequest(BaseModel):
    text: str = ""
    actor: str = "user"


# ── Helpers ──────────────────────────────────────────────────────────

def _require(task_id: str) -> Dict[str, Any]:
    task = codex_manager.resolve_ref(task_id)
    if not task:
        raise HTTPException(404, f"Task not found: {task_id}")
    return task


def _guard(fn, *args, **kwargs):
    """Translate the manager's ValueError contract into HTTP 400."""
    try:
        return fn(*args, **kwargs)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[Codex] API error: {e}", exc_info=True)
        raise HTTPException(500, str(e))


# ── Endpoints ────────────────────────────────────────────────────────

class SettingsRequest(BaseModel):
    auto_approve: bool


@router.get("/settings")
async def get_settings():
    """Board policy. `auto_approve` skips the human gate for new tasks."""
    from tubecli.extensions.codex.manager import auto_approve_enabled

    return {"auto_approve": auto_approve_enabled()}


@router.put("/settings")
async def update_settings(req: SettingsRequest):
    from tubecli.config import set_setting

    if not set_setting("codex_auto_approve", bool(req.auto_approve)):
        raise HTTPException(500, "Could not save the setting.")
    return {"status": "updated", "auto_approve": bool(req.auto_approve)}


@router.get("/stats")
async def get_stats():
    return codex_manager.get_stats()


# ── Tự đăng theo TỪNG agent (14/11/2026) ─────────────────────────────────────
# Contabo: 78 video dựng xong nằm ở review vì bước Publish của tự đăng bị tắt, mà connector không sửa được
# /codex/settings lẫn agent. Hai route hẹp này chỉ đọc / đổi đúng công tắc đăng + trần mỗi ngày của một agent.
class AutopublishPatch(BaseModel):
    publish: Optional[bool] = None
    daily_limit: Optional[int] = None
    channel_unverified: Optional[bool] = None       # false = kênh ĐÃ xác minh: gỡ cờ + gỡ lần tự dừng vì video dài
    when: Optional[str] = None                      # "now" | "slots"
    slots: Optional[str] = None                     # "12:00, 19:00"


def _autopublish_agent(agent_id: str):
    from tubecli.core.agent import agent_manager
    agent = agent_manager.get(agent_id)
    if not agent:
        raise HTTPException(404, f"Agent {agent_id} not found")
    return agent


@router.get("/autopublish/{agent_id}")
async def get_autopublish(agent_id: str):
    """Tình trạng tự đăng của một agent: công tắc, trần ngày, đã đăng hôm nay, đang tự dừng vì sao."""
    from tubecli.extensions.content_video import autopublish
    return autopublish.status(_autopublish_agent(agent_id))


@router.patch("/autopublish/{agent_id}")
async def patch_autopublish(agent_id: str, req: AutopublishPatch, request: Request = None):
    """Bật / tắt bước Publish của tự đăng cho một agent, và / hoặc đổi trần video mỗi ngày (1–20)."""
    from tubecli.extensions.content_video import autopublish
    agent = _autopublish_agent(agent_id)
    if all(v is None for v in (req.publish, req.daily_limit, req.channel_unverified, req.when, req.slots)):
        raise HTTPException(400, "Send at least one of: publish (true/false), daily_limit (1-20), channel_unverified "
                                 "(true/false), when (now | slots), slots (\"12:00, 19:00\").")
    publish = bool(getattr(agent, "auto_publish", False)) if req.publish is None else bool(req.publish)
    by = (str(request.headers.get("x-tubecli-agent") or "").strip() if request is not None else "") or "owner"
    by = by[:40]
    try:
        return {"status": "updated", **autopublish.set_publish(agent_id, publish, req.daily_limit,
                                                               req.channel_unverified, req.when, req.slots, by=by)}
    except ValueError as e:
        raise HTTPException(400, str(e))


# Trường CHỈ dùng khi mở thẻ ra (kế hoạch AI, kết quả) — đo 20/9/2026 trên 50 task: cả gói 790 KB, riêng `plan`
# 582 KB (74 %) và `result` 47 KB. Bảng đóng chỉ cần title/goal/status/steps. Bỏ hai trường này cho lần tải danh
# sách, rồi mở thẻ nào tải chi tiết thẻ ấy: gói còn ~160 KB, và trang trong node Flow (đi qua tunnel) hết cảm giác treo.
DETAIL_ONLY_FIELDS = ("plan", "result")


def _board_response(request: Request, group: str, lane: str, agent: str, language: str, q: str, sort: str,
                    offset: int, limit: int):
    """`view=board` (bảng việc, 25/9/2026): mỗi task một dòng gọn (manager.board_row) + đếm nhóm + làn tạm dừng, có
    phân trang. ETag tính trên nội dung (không tính `now`) → bảng hỏi lại mỗi 5 giây mà không có gì đổi thì nhận 304
    rỗng thay vì 371 KB."""
    import hashlib
    import json as _json

    rows, total = codex_manager.query_tasks(group=group, lane=lane, agent=agent, language=language, q=q, sort=sort,
                                            offset=offset, limit=limit)
    body: Dict[str, Any] = {"view": "board", "tasks": rows, "count": len(rows), "total": total,
                            "offset": max(0, int(offset or 0)), "limit": int(limit or 0),
                            "has_more": max(0, int(offset or 0)) + len(rows) < total,
                            "stats": codex_manager.get_stats(), "lane_pauses": codex_manager.lane_pauses()}
    digest = hashlib.sha1(_json.dumps(body, sort_keys=True, default=str, ensure_ascii=False).encode("utf-8")).hexdigest()
    etag = f'W/"{digest[:24]}"'
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    body["now"] = codex_manager.server_now()
    return JSONResponse(body, headers=headers)


@router.get("/tasks")
async def list_tasks(request: Request = None, status: str = "", limit: int = 50, created_by: str = "", slim: int = 0,
                     view: str = "", group: str = "all", lane: str = "", agent: str = "", language: str = "",
                     q: str = "", sort: str = "newest", offset: int = 0):
    if view == "board":
        return _board_response(request, group, lane, agent, language, q, sort, offset, limit)
    if status and status != "active" and status not in ALL_STATES:
        raise HTTPException(400, f"Unknown status: {status}")
    tasks = codex_manager.list_tasks(status=status, limit=limit, created_by=created_by)
    if slim:
        # `has_result` để thẻ đóng vẫn biết task đã có kết quả (nút Chấp nhận / xem trước) mà không phải chở cả bài.
        tasks = [dict({k: v for k, v in t.items() if k not in DETAIL_ONLY_FIELDS},
                      has_result=bool(t.get("result")), has_plan=bool(t.get("plan"))) for t in tasks]
    # `now` = đồng hồ MÁY CHỦ. Thẻ đếm "mấy phút trước" theo mốc này thay vì đồng hồ
    # máy người xem, nên máy khách sai giờ cũng không đẻ ra "task vừa tạo, 5h trước".
    return {"tasks": tasks, "count": len(tasks), "now": codex_manager.server_now(), "slim": bool(slim),
            # Làn đang tạm dừng vì hết quota — bảng hiện dòng báo + nút «Tiếp tục ngay».
            "lane_pauses": codex_manager.lane_pauses()}


@router.post("/lanes/{lane}/resume")
async def resume_lane(lane: str):
    """Mở lại làn đã tạm dừng (hết quota) ngay, không chờ hạn."""
    return {"ok": True, "lane": lane, "resumed": codex_manager.resume_lane(lane, actor="user")}


class BulkAcceptRequest(BaseModel):
    actor: str = "user"
    dry_run: bool = False


class BulkCloseRequest(BaseModel):
    older_than_days: float = 7
    actor: str = "user"
    dry_run: bool = False


# Dọn bảng hàng loạt (10/11/2026). LUỒNG PHỤ: duyệt mọi task + đọc sổ sự kiện của từng task review là việc đĩa, không
# được làm trên vòng sự kiện (cả máy chủ đứng trong lúc đó).
@router.post("/bulk/accept-published")
async def bulk_accept_published(req: BulkAcceptRequest = BulkAcceptRequest()):
    """Nhận mọi task TỰ ĐĂNG đang ở Review mà video đã lên kênh thật (checkpoint có video id). dry_run → chỉ đếm."""
    return await asyncio.to_thread(_guard, codex_manager.bulk_accept_published, actor=req.actor,
                                   dry_run=req.dry_run)


@router.post("/bulk/close-failed")
async def bulk_close_failed(req: BulkCloseRequest = BulkCloseRequest()):
    """Đóng (huỷ — giữ dữ liệu, Chạy lại được) mọi task hỏng cũ hơn older_than_days ngày. dry_run → chỉ đếm."""
    return await asyncio.to_thread(_guard, codex_manager.bulk_close_failed, req.older_than_days,
                                   actor=req.actor, dry_run=req.dry_run)


# ── Dọn ô review (28/11/2026, content_video/board_triage.py) ─────────────────
class CloseUnproductiveRequest(BaseModel):
    older_than_days: float = 0
    actor: str = "user"
    dry_run: bool = False


class CloseDuplicatesRequest(BaseModel):
    actor: str = "user"
    dry_run: bool = False
    include_rendered: bool = False      # mặc định bản trùng ĐÃ có file video chỉ được gắn nhãn, không bị đóng
    label_only: bool = False
    within_days: float = 60


class ResolvePublishRequest(BaseModel):
    actor: str = "user"
    dry_run: bool = False
    limit: int = 50


def _triage():
    try:
        from tubecli.extensions.content_video import board_triage
        return board_triage
    except Exception as e:      # noqa: BLE001
        raise HTTPException(501, f"This needs the Content Video extension: {e}")


@router.post("/bulk/close-unproductive")
async def bulk_close_unproductive(req: CloseUnproductiveRequest = CloseUnproductiveRequest()):
    """Đóng task đang review KHÔNG ra sản phẩm (lạc ngách / trùng / chưa dựng gì, agent chỉ từ chối bằng chữ)."""
    bt = _triage()
    return await asyncio.to_thread(_job_call, bt.bulk_close_unproductive, req.older_than_days, actor=req.actor,
                                   dry_run=req.dry_run)


@router.post("/bulk/close-duplicates")
async def bulk_close_duplicates(req: CloseDuplicatesRequest = CloseDuplicatesRequest()):
    """Gắn nhãn DUPLICATE_OF #n cho bản trùng chủ đề đang review rồi đóng (mặc định chỉ bản chưa có video)."""
    bt = _triage()
    return await asyncio.to_thread(_job_call, bt.bulk_close_duplicates, actor=req.actor, dry_run=req.dry_run,
                                   include_rendered=req.include_rendered, label_only=req.label_only,
                                   within_days=req.within_days)


@router.post("/bulk/resolve-publish")
async def bulk_resolve_publish(req: ResolvePublishRequest = ResolvePublishRequest()):
    """Chạy NỀN: tìm lại link video thật cho mọi task review ghi «Published» mà link không phải video. Theo dõi bằng
    GET /bulk/resolve-publish."""
    bt = _triage()
    return await asyncio.to_thread(bt.start_bulk_resolve, actor=req.actor, dry_run=req.dry_run, limit=req.limit)


@router.get("/bulk/resolve-publish")
async def bulk_resolve_publish_status():
    return _triage().bulk_resolve_status()


@router.post("/tasks/{task_id}/resolve-publish")
async def resolve_publish(task_id: str, req: ResolvePublishRequest = ResolvePublishRequest()):
    """Tìm lại link youtu.be/<id> của task này (YouTube API của kênh, rồi tìm kiếm công khai đúng kênh)."""
    task = _require(task_id)
    bt = _triage()
    return await asyncio.to_thread(_job_call, bt.resolve_publish, task["id"], actor=req.actor, dry_run=req.dry_run)


@router.get("/tasks/{task_id}/close-safety")
async def close_safety(task_id: str):
    """Huỷ / đóng task này có cần chủ duyệt không (Codex GPT, trình kết nối): an toàn = review/failed, không video,
    không đăng gì."""
    task = _require(task_id)
    safe, why = await asyncio.to_thread(codex_manager.close_safety, task["id"])
    return {"task": task.get("seq"), "safe": safe, "reason": why}


@router.post("/tasks")
async def create_task(req: CreateTaskRequest):
    task = _guard(
        codex_manager.create_task,
        goal=req.goal,
        title=req.title,
        created_by=req.created_by,
        origin=req.origin,
        assignee_type=req.assignee_type,
        assignee_id=req.assignee_id,
        assignee_name=req.assignee_name,
        skill_name=req.skill_name,
        approval_required=req.approval_required,
        priority=req.priority,
        lane=req.lane,
        hold=req.hold,
    )
    return {"status": "created", "task": task}


@router.get("/tasks/{task_id}")
async def get_task(task_id: str, events: int = 50, request: Request = None):
    task = _require(task_id)
    body = {
        "task": task,
        "events": _public_events(codex_manager.get_events(task["id"], limit=events)),
    }
    if request is not None and not events:
        # Live view hỏi lại chi tiết task đang chạy mỗi nhịp (`?events=0`): ETag trên nội dung → không đổi thì 304 rỗng
        # thay vì gửi lại cả task (kế hoạch + kết quả hàng chục KB qua tunnel) — user 14/11/2026 «bạn giảm giúp tôi».
        import hashlib
        import json as _json
        digest = hashlib.sha1(_json.dumps(body, sort_keys=True, default=str, ensure_ascii=False).encode("utf-8")).hexdigest()
        etag = f'W/"{digest[:24]}"'
        headers = {"ETag": etag, "Cache-Control": "no-cache"}
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers=headers)
        return JSONResponse(body, headers=headers)
    return body


@router.put("/tasks/{task_id}")
async def update_task(task_id: str, req: UpdateTaskRequest):
    task = _require(task_id)
    updated = _guard(
        codex_manager.update_task, task["id"], **req.dict(exclude_none=True)
    )
    return {"status": "updated", "task": updated}


# Xem trước file mà một task trả về (mp4 của content_video, ảnh của Thumbnail
# Studio…). Không phải route đọc file tự do: đường dẫn phải xuất hiện NGUYÊN VĂN
# trong kết quả của đúng task đó, và chỉ các loại media. Có Range để <video>
# tua được.
_PREVIEW_TYPES = {
    ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/x-m4v",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
    ".gif": "image/gif", ".mp3": "audio/mpeg", ".wav": "audio/wav",
}


def preview_allowed(task: Dict[str, Any], path: str) -> bool:
    """Đường dẫn có nằm trong kết quả của task không (so cả dạng / và \\)."""
    text = str((task or {}).get("result") or "")
    p = str(path or "").strip()
    if not p or not text:
        return False
    return p in text or p.replace("\\", "/") in text.replace("\\", "/")


def _range_stream(filepath: str, start: int, end: int, chunk: int = 1 << 20):
    with open(filepath, "rb") as f:
        f.seek(start)
        left = end - start + 1
        while left > 0:
            data = f.read(min(chunk, left))
            if not data:
                break
            left -= len(data)
            yield data


@router.get("/tasks/{task_id}/file")
async def task_file(task_id: str, path: str, request: Request):
    task = _require(task_id)
    ext = os.path.splitext(path)[1].lower()
    if ext not in _PREVIEW_TYPES:
        raise HTTPException(415, "Only media files can be previewed")
    if not preview_allowed(task, path):
        raise HTTPException(403, "That file is not part of this task's result")
    filepath = os.path.abspath(path)
    if not os.path.isfile(filepath):
        raise HTTPException(404, "File not found")
    media = _PREVIEW_TYPES[ext]
    size = os.path.getsize(filepath)
    rng = request.headers.get("range") or ""
    m = re.match(r"bytes=(\d*)-(\d*)", rng)
    if m and size:
        start = int(m.group(1) or 0)
        end = int(m.group(2) or size - 1)
        end = min(end, size - 1)
        if start > end:
            raise HTTPException(416, "Range not satisfiable")
        headers = {"Content-Range": f"bytes {start}-{end}/{size}", "Accept-Ranges": "bytes",
                   "Content-Length": str(end - start + 1)}
        return StreamingResponse(_range_stream(filepath, start, end), status_code=206,
                                 media_type=media, headers=headers)
    return FileResponse(filepath, media_type=media, headers={"Accept-Ranges": "bytes"})


_EVENT_DATA_KEEP = ("step", "status", "progress", "label", "elapsed", "detail")


def _public_events(events):
    """Sự kiện gửi lên trình duyệt: KHÔNG kèm data lớn (sự kiện checkpoint mang cả kịch bản — mỗi lần làm mới tải lại
    vài chục KB, user 15/9/2026: "tốn ram"), ẩn hẳn dòng checkpoint (vô nghĩa với người xem). Pipeline đọc checkpoint
    thẳng từ codex_manager phía máy chủ nên không bị ảnh hưởng."""
    out = []
    for ev in events or []:
        data = ev.get("data") if isinstance(ev.get("data"), dict) else None
        if data and "checkpoint" in data:
            continue
        item = {k: v for k, v in ev.items() if k != "data"}
        if data:
            small = {k: data[k] for k in _EVENT_DATA_KEEP if k in data}
            if small:
                item["data"] = small
        out.append(item)
    return out


@router.get("/tasks/{task_id}/events")
async def get_events(task_id: str, after: str = "", limit: int = 200):
    task = _require(task_id)
    return {"events": _public_events(codex_manager.get_events(task["id"], after=after, limit=limit))}


@router.post("/tasks/{task_id}/approve")
async def approve_task(task_id: str, req: DecisionRequest = DecisionRequest()):
    task = _require(task_id)
    return {"status": "approved", "task": _guard(
        codex_manager.approve, task["id"], actor=req.actor, note=req.note
    )}


@router.post("/tasks/{task_id}/reject")
async def reject_task(task_id: str, req: DecisionRequest = DecisionRequest()):
    task = _require(task_id)
    return {"status": "rejected", "task": _guard(
        codex_manager.reject, task["id"], actor=req.actor, note=req.note
    )}


@router.post("/tasks/{task_id}/cancel")
async def cancel_task(task_id: str, req: DecisionRequest = DecisionRequest()):
    task = _require(task_id)
    return {"status": "cancelled", "task": _guard(
        codex_manager.cancel, task["id"], actor=req.actor
    )}


@router.delete("/tasks/{task_id}")
async def delete_task(task_id: str, purge: bool = False, actor: str = "user"):
    """Xoá hẳn task. purge=1 → xoá cả file của lượt chạy (tập Content Studio, ảnh, giọng,
    video, link chia sẻ) qua hook của extension đã tạo task."""
    task = _require(task_id)
    # LUỒNG PHỤ: hook purge của content_video gọi HTTP ngược vào CHÍNH máy chủ (storyboard, link chia sẻ). Chạy trên
    # vòng sự kiện thì nó tự chờ chính nó tới hết thời gian chờ — mỗi lượt xoá kèm purge treo CẢ máy chủ 1–2 phút
    # (VPS 49, 22/10/2026) và các file tìm qua storyboard không bị xoá.
    out = await asyncio.to_thread(_guard, codex_manager.delete, task["id"], purge=purge, actor=actor)
    return {"status": "deleted", "task": out["task"], "purge": out["purge"]}


@router.post("/tasks/{task_id}/retry")
async def retry_task(task_id: str, req: DecisionRequest = DecisionRequest()):
    task = _require(task_id)
    return {"status": "queued", "task": _guard(
        codex_manager.retry, task["id"], actor=req.actor
    )}


@router.post("/tasks/{task_id}/run-now")
async def run_now_task(task_id: str, req: DecisionRequest = DecisionRequest()):
    """Task trong hàng đợi chạy ngay, không chờ tới lượt."""
    task = _require(task_id)
    return {"status": "queued", "task": _guard(
        codex_manager.run_now, task["id"], actor=req.actor
    )}


@router.post("/tasks/{task_id}/review")
async def review_task(task_id: str, req: ReviewRequest):
    task = _require(task_id)
    return {"status": "reviewed", "task": _guard(
        codex_manager.complete_review,
        task["id"], req.accepted, actor=req.actor, feedback=req.feedback,
    )}


# ── Đăng video ĐÃ DỰNG của một task đang ở Review (14/11/2026) ───────────────
# contabo: 74 task «Auto video» nằm Review với bước Publish tắt; Accept chỉ đóng task. Route này xếp MỘT việc đăng vào
# hàng đợi trình duyệt an toàn RAM của content_video (publish_jobs.py) rồi trả về ngay — đăng mất nhiều phút. Đăng
# xong: link thật vào kết quả + checkpoint, task sang DONE, KHÔNG gọi hook on_accept. Thân request là dict tự do để
# người gọi (connector) gửi đúng các trường đã hẹn: title, description, tags, category_id, privacy, channel (+ profile,
# when, force).
def _publish_jobs():
    try:
        from tubecli.extensions.content_video import publish_jobs
        return publish_jobs
    except Exception as e:      # noqa: BLE001
        raise HTTPException(501, f"Publishing needs the Content Video extension: {e}")


def _job_call(fn, *args, **kwargs):
    pj = _publish_jobs()
    try:
        return fn(*args, **kwargs)
    except pj.JobError as e:
        raise HTTPException(e.status, {"error": e.message, "code": e.code, **e.extra})


@router.post("/tasks/{task_id}/publish")
async def publish_task(task_id: str, body: Optional[Dict[str, Any]] = None):
    """Đăng video đã dựng của task lên YouTube qua hồ sơ trình duyệt. Trả việc đã xếp hàng (202)."""
    task = _require(task_id)
    pj = _publish_jobs()
    body = body if isinstance(body, dict) else {}
    job = await asyncio.to_thread(_job_call, pj.request_publish, task["id"], body,
                                  str(body.get("actor") or "user"))
    return JSONResponse(status_code=202, content={"status": "queued", "job": job})


@router.post("/tasks/{task_id}/published")
@router.put("/tasks/{task_id}/published")
async def mark_task_published(task_id: str, body: Optional[Dict[str, Any]] = None):
    """Video của task đã được đăng TAY ngoài TubeCLI: ghi link, chuyển done, tính vào trần ngày. Không tải gì lên."""
    task = _require(task_id)
    pj = _publish_jobs()
    body = body if isinstance(body, dict) else {}
    out = await asyncio.to_thread(_job_call, pj.mark_published, task["id"], body, str(body.get("actor") or "user"))
    return {"status": "marked", **out}


@router.get("/tasks/{task_id}/publish")
async def publish_task_status(task_id: str):
    """Việc đăng mới nhất của task + video đã đăng (nếu có)."""
    task = _require(task_id)
    pj = _publish_jobs()
    job = pj.job_for_task(task["id"])
    return {"task": {"id": task["id"], "seq": task.get("seq"), "status": task.get("status")},
            "published": await asyncio.to_thread(codex_manager.published_video, task["id"]) or None,
            "job": pj.public(job) if job else None}


@router.post("/tasks/{task_id}/plan")
async def plan_task(task_id: str):
    """Ask the brain to decompose the goal into steps (blocking LLM call)."""
    task = _require(task_id)
    try:
        updated = await asyncio.to_thread(codex_manager.plan_task, task["id"])
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        logger.error(f"[Codex] plan_task failed: {e}", exc_info=True)
        raise HTTPException(500, str(e))
    return {"status": "planned", "task": updated}


@router.get("/task-kinds")
async def list_task_kinds(lang: str = "en"):
    """Loại việc do extension khai cho cửa sổ «Nhiệm vụ mới» (codex/pipelines.register_task_kind) — đã dịch theo
    `lang`. Chỉ loại có pipeline đang đăng ký (extension đã bật); lõi không có loại nào ở đây."""
    try:
        from tubecli.extensions.codex.pipelines import task_kinds

        return {"kinds": task_kinds(lang)}
    except Exception as e:
        logger.warning(f"[Codex] task-kinds: {e}")
        return {"kinds": []}


@router.get("/assignees")
async def list_assignees():
    """Agents and teams available as delegation targets (for the UI picker)."""
    agents: List[Dict[str, str]] = []
    teams: List[Dict[str, str]] = []
    try:
        from tubecli.core.agent import agent_manager, granted_auth_creds

        agents = [
            # `model` để cửa sổ "Tạo video" nói được AI NÀO viết kịch bản — chuỗi
            # lỗi định tuyến 9Router/OpenRouter đều bắt đầu từ chỗ không ai thấy nó.
            {"id": a.id, "name": a.name, "role": a.role or "general",
             "model": str(getattr(a, "model", "") or ""),
             # Tài khoản đã cấp ở tab Auth (credential_id): ô «Lưu lên Google Drive» chọn sẵn theo đây.
             "auth_creds": granted_auth_creds(getattr(a, "system_prompt", "") or "")}
            for a in agent_manager.get_all()
        ]
    except Exception as e:
        logger.warning(f"[Codex] Could not list agents: {e}")
    try:
        from tubecli.extensions.multi_agents.extension import orchestrator

        teams = [
            {"id": t.id, "name": t.name, "strategy": getattr(t, "strategy", "")}
            for t in orchestrator.get_all_teams()
        ]
    except Exception as e:
        logger.debug(f"[Codex] Could not list teams: {e}")
    return {"agents": agents, "teams": teams}


@router.post("/command", response_class=PlainTextResponse)
async def run_command(req: CommandRequest):
    """Deterministic text command ('codex', 'approve 3', ...) — no LLM involved.

    This is the endpoint the registered Codex skill points at, giving Telegram a
    zero-token path into the board.

    Returns PLAIN TEXT on purpose: AgentBrain.autonomous_run's extension_action
    branch (core/brain.py:598-631) passes a JSON body through
    format_skill_result, which truncates every value at 300 chars and may spend
    an extra LLM call. A non-JSON body takes the `return resp.text[:2000]`
    path instead, so the board reaches the user verbatim.
    """
    from tubecli.extensions.codex.telegram import handle_command

    return handle_command(req.text, actor=req.actor)


@router.get("/worker")
async def worker_status():
    try:
        from tubecli.extensions.codex.worker import codex_worker

        return codex_worker.status()
    except Exception as e:
        raise HTTPException(500, str(e))
