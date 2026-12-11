"""/api/v1/muse — Muse (muse.ai, agent AI của Meta) làm nhà cung cấp AI như 9Router.

Hai nhóm route:
  * quản lý: GET status · GET/PUT settings (hồ sơ trình duyệt giữ phiên Muse, số lượt mỗi chat phụ) · POST test
  * cổng chuẩn OpenAI ở /api/v1/muse/v1: GET models · POST chat/completions (cả stream) · POST images/generations
    — cho chỗ nào chỉ biết gọi kiểu OpenAI qua HTTP: Content Studio đọc PROVIDERS["muse"]["base_url"], storyboard
    của «Tạo video từ nội dung» stream qua brain.openai_compat_params. Brain và bộ vẽ ảnh của lõi gọi thẳng
    tubecli.core.muse, không qua HTTP.

Mọi lời gọi Muse chạy trong thread (asyncio.to_thread): mỗi lượt lái trình duyệt mất 5–60 s.
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
import time
import uuid
from typing import Any, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from starlette.responses import JSONResponse, StreamingResponse

from tubecli.core import muse

router = APIRouter(prefix="/api/v1/muse", tags=["muse"])

# kind của MuseError → mã HTTP (client kiểu OpenAI đọc mã để biết nên thử lại hay báo cấu hình).
_STATUS = {"config": 400, "refused": 400, "auth": 401, "approval": 409, "busy": 429,
           "browser": 503, "timeout": 504, "error": 502}


def _where(e: "muse.MuseError") -> dict:
    """Lỗi xảy ra ở MÁY nào, TRÌNH DUYỆT (hồ sơ) nào — user 14/11/2026: lỗi Muse qua khoá/connector chỉ thấy
    «did not finish within 180 s», không biết vào máy nào xem. Lượt chạy ở nút Muse từ xa → máy + hồ sơ CỦA NÚT ẤY
    (nút cũ chưa báo thì chỉ có địa chỉ nút)."""
    remote = getattr(e, "where", None)
    if isinstance(remote, dict) and remote:
        return {k: v for k, v in remote.items() if v}
    try:
        from tubecli.core import cloud_identity
        out = cloud_identity.server_label()
    except Exception:      # noqa: BLE001
        out = {}
    prof = str(getattr(e, "profile", "") or "")
    if prof.startswith(muse.REMOTE_PREFIX) and prof[len(muse.REMOTE_PREFIX):].isdigit():
        # chỗ ngồi «remote<i>» mà nút không báo gì thêm → địa chỉ nút, không phải máy này
        try:
            node = (muse.settings().get("remotes") or [])[int(prof[len(muse.REMOTE_PREFIX):])]
            return {"node": str(node.get("base_url") or prof)}
        except (IndexError, ValueError, TypeError):
            return {"node": prof}
    out["browser"] = prof
    return {k: v for k, v in out.items() if v}


def _tag(w: dict) -> str:
    """«[server t3rwap (VPS Contabo) · browser muse-vinh-21]» — cho chỗ chỉ hiện câu lỗi."""
    bits = []
    srv = w.get("server_code") or ""
    if w.get("server_name"):
        srv = f"{srv} ({w['server_name']})" if srv else w["server_name"]
    if srv:
        bits.append(f"server {srv}")
    if w.get("browser"):
        bits.append(f"browser {w['browser']}")
    if w.get("node") and not srv:
        bits.append(f"remote node {w['node']}")
    return f" [{' · '.join(bits)}]" if bits else ""


def _error(e: "muse.MuseError") -> JSONResponse:
    w = _where(e)
    msg = f"Muse: {e}"
    if "[server " not in msg and "[browser " not in msg:      # lỗi nút từ xa đã kèm nhãn của nút → không gắn hai lần
        msg += _tag(w)
    return JSONResponse(status_code=_STATUS.get(e.kind, 502),
                        content={"error": {"message": msg, "type": "muse_" + e.kind, "code": e.kind, **w}})


def _profile_names() -> List[str]:
    """Tên hồ sơ trình duyệt để chọn (bỏ bản '<tên>_bas' — anh em của hồ sơ chính, không chọn riêng)."""
    try:
        root = muse._profiles_dir()
        return sorted(n for n in os.listdir(root)
                      if os.path.isdir(os.path.join(root, n)) and not n.endswith("_bas"))
    except Exception:      # noqa: BLE001
        return []


class MuseSettingsRequest(BaseModel):
    profile: Optional[str] = None          # None = giữ nguyên; "" = bỏ chọn
    turns_per_chat: Optional[int] = None
    extra_profiles: Optional[List[str]] = None   # tài khoản Muse PHỤ (mỗi hồ sơ một tài khoản) — vẽ song song
    lanes: Optional[int] = None                  # lượt cùng lúc MỖI tài khoản (1 = an toàn)
    remotes: Optional[List[dict]] = None         # nút Muse từ xa [{base_url, key, seats}] («giống 9Router», 9/10/2026)
    node_key: Optional[str] = None               # khoá để MÁY KHÁC gọi /api/v1/muse/v1/* của máy này


@router.get("/status")
async def api_status(quick: int = 0):
    """quick=1: không hỏi trang muse.ai từng hồ sơ (nhanh, cho trang «Xem live» hỏi định kỳ)."""
    return await asyncio.to_thread(muse.status, bool(quick))


def _public_settings() -> dict:
    """Cài đặt cho giao diện: khoá nút từ xa che bớt, khoá node chỉ báo có/không + 4 ký tự cuối."""
    st = muse.settings()
    st["remotes"] = [{**r, "key": (r["key"][:3] + "…" + r["key"][-3:]) if len(r.get("key") or "") > 8 else ("…" if r.get("key") else "")}
                     for r in st.get("remotes") or []]
    st.pop("node_key", "")
    keys = muse.node_keys()
    st["node_keys"] = keys
    # hộp thoại cũ chỉ biết một khoá: báo có/không + đuôi của khoá MỚI NHẤT
    st["node_key_set"] = bool(keys)
    st["node_key_tail"] = keys[-1]["tail"] if keys else ""
    return st


@router.get("/settings")
async def api_get_settings():
    return {**_public_settings(), "profiles": _profile_names(),
            "default_turns_per_chat": muse.DEFAULT_TURNS_PER_CHAT, "max_turns_per_chat": muse.MAX_TURNS_PER_CHAT,
            "max_lanes": muse.MAX_LANES, "max_remote_seats": muse.MAX_REMOTE_SEATS}


def _unmask_remotes(remotes: List[Any]) -> List[dict]:
    """Khoá bị che («abc…xyz») gửi lại y nguyên = giữ khoá cũ của nút cùng địa chỉ.

    So địa chỉ SAU chuẩn hoá (_node_url): hộp cài đặt gửi tên miền trần mà lõi lưu …/api/v1/muse → trước đây
    không khớp và khoá che bị lưu đè lên khoá thật (9/10/2026)."""
    old = {r["base_url"]: r.get("key", "") for r in muse.settings().get("remotes") or []}
    fixed = []
    for r in remotes:
        if not isinstance(r, dict):
            continue
        r = dict(r)
        url = muse._node_url(str(r.get("base_url") or r.get("url") or ""))
        if "…" in str(r.get("key") or "") and url in old:
            r["key"] = old[url]
        fixed.append(r)
    return fixed


class RemoteTestRequest(BaseModel):
    base_url: str
    key: Optional[str] = ""          # khoá che «abc…xyz» = dùng khoá đã lưu của nút cùng địa chỉ


@router.post("/remotes/test")
async def api_test_remote(req: RemoteTestRequest):
    """Gọi thử MỘT câu tới một nút Muse từ xa (trước khi lưu, hoặc nút «Test» trên từng máy)."""
    node = (_unmask_remotes([{"base_url": req.base_url, "key": req.key or ""}]) or [{}])[0]
    return await asyncio.to_thread(muse.test_remote, node.get("base_url") or req.base_url, node.get("key") or "")


@router.put("/settings")
async def api_put_settings(req: MuseSettingsRequest):
    try:
        remotes = req.remotes
        if remotes is not None:
            remotes = _unmask_remotes(remotes)
        muse.set_settings(profile=req.profile, turns_per_chat=req.turns_per_chat,
                          extra_profiles=req.extra_profiles, lanes=req.lanes, remotes=remotes, node_key=req.node_key)
        return _public_settings()
    except ValueError as e:
        raise HTTPException(400, str(e))


class NodeKeyRequest(BaseModel):
    label: Optional[str] = ""          # vd. tên máy sẽ dùng khoá này


@router.post("/node-key")
async def api_new_node_key(req: NodeKeyRequest = NodeKeyRequest()):
    """THÊM một khoá node (máy khác dùng để gọi Muse của máy này) — khoá cũ vẫn chạy; trả khoá đầy đủ MỘT lần."""
    try:
        return muse.add_node_key(req.label or "")
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.get("/node-keys")
async def api_node_keys():
    """Các khoá node còn hiệu lực: {id, label, tail, created_at, last_used_at, legacy} — không có khoá đầy đủ."""
    return {"node_keys": muse.node_keys(), "max": muse.MAX_NODE_KEYS}


@router.delete("/node-keys/{key_id}")
async def api_revoke_node_key(key_id: str):
    """Huỷ MỘT khoá — máy đang dùng khoá ấy ngừng mượn ngay, các khoá khác không đổi."""
    if not muse.revoke_node_key(key_id):
        raise HTTPException(404, "Node key not found")
    return {"success": True, "node_keys": muse.node_keys()}


@router.post("/test")
async def api_test():
    return await asyncio.to_thread(muse.test_chat)


# ── cổng chuẩn OpenAI ─────────────────────────────────────────────────────────

@router.get("/v1/models")
async def api_models():
    rows = [{"id": m, "object": "model", "created": 0, "owned_by": "muse", "type": "chat"} for m in muse.CHAT_MODELS]
    rows += [{"id": m, "object": "model", "created": 0, "owned_by": "muse", "type": "image"} for m in muse.IMAGE_MODELS]
    return {"object": "list", "data": rows}


class ChatRequest(BaseModel):
    model: str = muse.CHAT_MODEL
    messages: List[Any] = []
    stream: bool = False
    temperature: Optional[float] = None
    max_tokens: Optional[int] = None

    class Config:
        extra = "allow"


def _sse(obj: dict) -> str:
    return "data: " + json.dumps(obj, ensure_ascii=False) + "\n\n"


@router.post("/v1/chat/completions")
async def api_chat_completions(req: ChatRequest):
    if not req.messages:
        return JSONResponse(status_code=400, content={"error": {"message": "messages is required",
                                                                 "type": "invalid_request_error"}})
    # Chờ trả lời XONG rồi mới mở luồng: hỏng thì còn trả đúng mã lỗi (401/429/504…) thay vì một luồng 200
    # chứa câu lỗi mà phía gọi đem đi parse như kịch bản. Client đọc tối đa 600 s, Muse ít khi quá 300 s.
    try:
        text = await asyncio.to_thread(muse.chat_completion, list(req.messages), req.model or muse.CHAT_MODEL)
    except muse.MuseError as e:
        return _error(e)
    cid = "chatcmpl-muse-" + uuid.uuid4().hex[:12]
    created = int(time.time())
    model = req.model or muse.CHAT_MODEL
    usage = {"prompt_tokens": 0, "completion_tokens": max(1, len(text) // 4), "total_tokens": max(1, len(text) // 4)}
    if not req.stream:
        return {"id": cid, "object": "chat.completion", "created": created, "model": model,
                "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}],
                "usage": usage}

    def chunk(delta: dict, finish=None) -> str:
        return _sse({"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                     "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]})

    async def gen():
        yield chunk({"role": "assistant", "content": ""})
        for i in range(0, len(text), 400):
            yield chunk({"content": text[i:i + 400]})
        yield chunk({}, "stop")
        yield "data: [DONE]\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


class ImagesRequest(BaseModel):
    reference_images: Optional[List[str]] = None   # nút từ xa gửi ảnh tham chiếu (data URL / base64) — 9/10/2026
    thread_id: str = ""
    prompt: str
    model: str = muse.IMAGE_MODEL
    n: int = 1
    size: Optional[str] = None             # "1792x1024" kiểu OpenAI/9Router — chỉ lấy hướng khung
    aspect_ratio: Optional[str] = None     # "16:9" … thắng size khi có
    response_format: str = "b64_json"
    # Lưu ảnh thành FILE trên máy chủ (11/12/2026 — agent qua MCP: b64_json của một ảnh > 20 000 ký tự MCP trả về, bị cắt,
    # không dùng được). Tên file trần (vd "b10_hop") → data/images/muse/<tên>.jpg; n > 1 → <tên>_2.jpg, <tên>_3.jpg…
    output_path: str = ""
    include_b64: Optional[bool] = None    # None = có b64 khi KHÔNG lưu file (giữ hành vi cũ)


def aspect_from(size: Optional[str], aspect: Optional[str]) -> str:
    if aspect and aspect in muse.ASPECTS:
        return aspect
    try:
        w, h = (int(x) for x in str(size or "").lower().split("x", 1))
    except ValueError:
        return "16:9"
    if w == h:
        return "1:1"
    r = w / h
    if r >= 1.5:
        return "16:9"
    if r > 1:
        return "4:3"
    return "9:16" if r <= 0.67 else "3:4"


def _decode_refs(items) -> list:
    """reference_images (data URL / base64) → file tạm; trả đường dẫn (bên gọi xoá)."""
    import tempfile
    paths = []
    for s in (items or [])[:3]:
        s = str(s or "")
        if "," in s and s.startswith("data:"):
            s = s.split(",", 1)[1]
        try:
            raw = base64.b64decode(s)
        except Exception:      # noqa: BLE001
            continue
        if len(raw) < 100:
            continue
        fd, p = tempfile.mkstemp(prefix="muse_ref_", suffix=".png" if raw[:4] == b"\x89PNG" else ".jpg")
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
        paths.append(p)
    return paths


def _drop_files(paths) -> None:
    for p in paths or []:
        try:
            os.remove(p)
        except OSError:
            pass


@router.post("/v1/images/generations")
async def api_images(req: ImagesRequest):
    if not (req.prompt or "").strip():
        return JSONResponse(status_code=400, content={"error": {"message": "prompt is required",
                                                                 "type": "invalid_request_error"}})
    ar = aspect_from(req.size, req.aspect_ratio)
    refs = _decode_refs(req.reference_images)
    out = []
    try:
        for _ in range(max(1, min(4, int(req.n or 1)))):
            if refs or req.thread_id:
                data = await asyncio.to_thread(muse.generate_image_bytes, req.prompt, ar, refs or None,
                                               muse.IMAGE_TIMEOUT, req.thread_id or "")
            else:
                data = await asyncio.to_thread(muse.generate_image_bytes, req.prompt, ar)
            item = {"revised_prompt": req.prompt}
            dst = _save_target(_nth_name(req.output_path, len(out)), "images", ".jpg") if req.output_path else ""
            if dst:
                with open(dst, "wb") as f:
                    f.write(data)
                item.update(path=dst, bytes=len(data))
            if req.include_b64 or (req.include_b64 is None and not dst):
                item["b64_json"] = base64.b64encode(data).decode("ascii")
            out.append(item)
    except muse.MuseError as e:
        if not out:
            _drop_files(refs)
            return _error(e)
    finally:
        _drop_files(refs)
    return {"created": int(time.time()), "data": out}


class VideosRequest(BaseModel):
    prompt: str = ""
    aspect_ratio: str = "16:9"
    reference_images: Optional[List[str]] = None       # data URL / base64
    thread_id: str = ""
    continue_from: bool = False
    timeout: Optional[int] = None
    wait: Optional[bool] = True        # False = trả mã việc ngay, hỏi GET /v1/videos/jobs/{id} (tunnel Cloudflare cắt HTTP > 100 s)
    # Lưu clip thành FILE trên máy chủ thay vì chỉ trả base64 (4/11/2026): bên gọi qua MCP/HTTP không ghi được base64
    # ra đĩa, còn file tạm bị xoá ngay sau khi trả. Tên file trần (vd "b10_bong.mp4") → data/videos/muse/<tên>.
    output_path: str = ""
    include_b64: Optional[bool] = None   # None = có b64 khi KHÔNG lưu file (giữ hành vi cũ)

    class Config:
        extra = "allow"


# Việc quay clip chạy nền cho máy khác (9/10/2026): tunnel *.tubecreate.com trả 524 khi một HTTP quá ~100 s mà clip Muse
# mất 75–200 s → 2/5 cảnh raft #318 rớt. Giờ máy gọi gửi wait=false, nhận {id}, rồi hỏi tiến độ; kết quả giữ JOB_TTL giây.
_VIDEO_JOBS: dict = {}
JOB_TTL = 1800
# Chờ mặc định của API video khi bên gọi không nói (11/12/2026, agent linux-ts2: 180 s của pipeline không đủ, Muse giờ
# quay + dựng thẻ video lâu hơn). Pipeline content_video vẫn giữ muse.VIDEO_TIMEOUT (3 phút / cảnh, quy tắc 10/10/2026).
API_VIDEO_TIMEOUT = 600


def _prune_jobs() -> None:
    now = time.time()
    for k in [k for k, j in _VIDEO_JOBS.items() if now - float(j.get("created") or 0) > JOB_TTL]:
        _VIDEO_JOBS.pop(k, None)


def _save_target(name: str, kind: str = "videos", ext: str = ".mp4") -> str:
    """Tên file trần → <DATA_DIR>/<kind>/muse/<tên><ext> (không cho thoát khỏi thư mục đó). Ảnh: kind="images",
    ext=".jpg" (đuôi ảnh khác người gọi ghi — .png, .webp — vẫn đổi về .jpg: bytes là JPEG)."""
    name = os.path.basename(str(name or "").replace("\\", "/").strip()) if name else ""
    if not name:
        return ""
    stem, cur = os.path.splitext(name)
    if ext == ".mp4":
        name = name if cur.lower() == ".mp4" else name + ".mp4"
    else:
        name = (stem if cur.lower() in (".jpg", ".jpeg", ".png", ".webp") else name) + ext
    try:
        from tubecli.config import DATA_DIR
        base = os.path.join(str(DATA_DIR), kind, "muse")
    except Exception:      # noqa: BLE001
        base = os.path.join(os.path.expanduser("~"), f"tubecli_muse_{kind}")
    os.makedirs(base, exist_ok=True)
    return os.path.join(base, name)


def _nth_name(name: str, i: int) -> str:
    """Ảnh thứ i (0 = đầu) của một lượt n ảnh: «hop» → hop, hop_2, hop_3…"""
    if i <= 0:
        return name
    stem, ext = os.path.splitext(os.path.basename(str(name or "")))
    return f"{stem}_{i + 1}{ext}"


def _clip_payload(clip: dict, output_path: str = "", include_b64=None) -> dict:
    item = {"thread_id": clip.get("thread_id", ""), "width": clip.get("width"), "height": clip.get("height"),
            "duration": clip.get("duration")}
    dst = _save_target(output_path)
    if dst:
        import shutil
        shutil.copyfile(clip["path"], dst)
        item["path"] = dst
        poster = clip.get("poster")
        if poster and os.path.isfile(str(poster)):
            pdst = os.path.splitext(dst)[0] + os.path.splitext(str(poster))[1]
            shutil.copyfile(str(poster), pdst)
            item["poster"] = pdst
    if include_b64 or (include_b64 is None and not dst):
        with open(clip["path"], "rb") as f:
            item["b64_json"] = base64.b64encode(f.read()).decode("ascii")
    return {"created": int(time.time()), "data": [item]}


def _cleanup_clip(refs: List[str], tmp: str) -> None:
    _drop_files(refs)
    try:
        import shutil
        shutil.rmtree(tmp, ignore_errors=True)
    except Exception:      # noqa: BLE001
        pass


def _job_run(job_id: str, prompt: str, tmp: str, refs: List[str], ar: str, cont: bool, tid: str, timeout: int,
             output_path: str = "", include_b64=None) -> None:
    job = _VIDEO_JOBS.get(job_id)
    if job is None:
        return
    try:
        clip = muse.generate_video_clip(prompt, tmp, refs, ar, cont, tid, timeout)
        job.update(status="done", result=_clip_payload(clip, output_path, include_b64))
    except muse.MuseError as e:
        job.update(status="error", error=e)
    except Exception as e:      # noqa: BLE001
        job.update(status="error", error=muse.MuseError("error", str(e)[:200]))
    finally:
        _cleanup_clip(refs, tmp)


@router.post("/v1/videos/generations")
async def api_videos(req: VideosRequest):
    """MỘT clip Muse cho máy khác (nút Muse từ xa, 9/10/2026): {data: [{b64_json (mp4), thread_id, width, height,
    duration}]}. Lỗi → {error: {code: kind}} để bên gọi dựng lại MuseError cùng kind.
    wait=false → {id, status: "running"} ngay; lấy kết quả ở GET /v1/videos/jobs/{id}."""
    if not (req.prompt or "").strip():
        return JSONResponse(status_code=400, content={"error": {"message": "prompt is required",
                                                                 "type": "invalid_request_error"}})
    refs = _decode_refs(req.reference_images)
    import tempfile
    tmp = tempfile.mkdtemp(prefix="muse_vid_")
    args = (req.prompt, tmp, refs, req.aspect_ratio or "16:9", bool(req.continue_from), req.thread_id or "",
            int(req.timeout or API_VIDEO_TIMEOUT))
    if req.wait is False:
        import threading
        _prune_jobs()
        job_id = uuid.uuid4().hex[:12]
        _VIDEO_JOBS[job_id] = {"status": "running", "created": time.time()}
        threading.Thread(target=_job_run, args=(job_id,) + args + (req.output_path or "", req.include_b64), daemon=True,
                         name=f"muse-job-{job_id}").start()
        return {"id": job_id, "status": "running"}
    try:
        clip = await asyncio.to_thread(muse.generate_video_clip, *args)
        return _clip_payload(clip, req.output_path or "", req.include_b64)
    except muse.MuseError as e:
        return _error(e)
    finally:
        _cleanup_clip(refs, tmp)


@router.get("/v1/videos/jobs/{job_id}")
async def api_video_job(job_id: str):
    """Tiến độ / kết quả việc quay clip nền: {status: running} | {status: done, data: [...]} | lỗi {error: {code}} (mã HTTP theo kind)."""
    _prune_jobs()
    job = _VIDEO_JOBS.get(job_id)
    if job is None:
        return JSONResponse(status_code=404, content={"error": {"message": "unknown or expired video job", "type": "muse_error",
                                                                 "code": "error"}})
    if job.get("status") == "running":
        return {"id": job_id, "status": "running"}
    if job.get("status") == "error":
        return _error(job["error"])
    return {"id": job_id, "status": "done", **job["result"]}
