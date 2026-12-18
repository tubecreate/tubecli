"""
Content Video — an agent turns what it read and watched into a video.

The pipeline itself (pipeline.py) is hosted on codex like video_studio's reup:
durable, approval-gated, stepped, cancellable, visible on /codex, the chat
card and Telegram. This module is the thin shell around it: registration,
the routes, and the verbs an agent can emit from chat or Telegram.
"""
import logging
import os
import re
from typing import Any, Dict, List, Optional

from tubecli.core.extension_manager import Extension

logger = logging.getLogger("ContentVideo")
# on_enable chạy lại mỗi lượt dò extension → quét dấu «đã lên Drive» của task cũ chỉ một lần mỗi tiến trình.
_DRIVE_MARKS_DONE = False

# Options a verb may pass straight through to the pipeline.
_PASSTHROUGH = ("day", "aspect_ratio", "style", "title", "tts_voice", "max_items",
                "max_videos", "language", "target_words", "preset",
                "publish", "publish_channel_name", "publish_channel_id", "publish_privacy",
                "publish_profile", "thumbnail", "thumbnail_template", "look")


def _urls(value: Any) -> List[str]:
    if isinstance(value, str):
        value = re.split(r"[\s,]+", value)
    return [str(v).strip() for v in (value or []) if str(v).strip().startswith("http")]


class ContentVideoExtension(Extension):
    name = "content_video"
    version = "1.0.0"
    description = "Agent gom những gì đã đọc/xem → kịch bản → Content Studio → video, chạy trên Codex"
    author = "TubeCreate"
    extension_type = "system"

    def __init__(self):
        super().__init__()
        self.extension_dir = os.path.dirname(os.path.abspath(__file__))

    def on_enable(self):
        """Idempotent — on_enable re-fires on every discovery pass. No threads here."""
        # Content Studio's engine shells out to a bare "ffmpeg"; a server started
        # from a launcher inherits a PATH that often has none. Same fix as video_studio.
        try:
            from tubecli.extensions.video_studio.ffmpeg_utils import ensure_on_path

            ensure_on_path()
        except Exception as e:
            logger.warning(f"[ContentVideo] could not make ffmpeg discoverable: {e}")

        # Stage 2 starts when the reviewer ACCEPTS the script: codex calls this
        # hook. Registering is idempotent, so on_enable re-firing is harmless.
        try:
            from tubecli.extensions.codex.manager import codex_manager
            from tubecli.extensions.content_video.pipeline import KIND_PLAN, create_render_task

            codex_manager.on_accept(KIND_PLAN, create_render_task)
        except Exception as e:
            logger.warning(f"[ContentVideo] could not register the accept hook: {e}")

        # Lượt video tự động / dựng kết thúc mà KHÔNG ra sản phẩm (lạc ngách, trùng chủ đề, không có file video) ⇒ task
        # hỏng kèm lý do thay vì nằm ô review (28/11/2026). Task kế hoạch (duyệt kịch bản) không đổi.
        try:
            from tubecli.extensions.codex.manager import codex_manager
            from tubecli.extensions.content_video import board_triage

            for kind in board_triage.KINDS:
                codex_manager.on_result(kind, board_triage.result_hook)
        except Exception as e:
            logger.warning(f"[ContentVideo] could not register the result hook: {e}")

        # Nút Xoá của Codex chọn "xoá cả file": chỉ pipeline biết tập Studio, ảnh, giọng,
        # video của lượt chạy nằm đâu — Codex chỉ giữ checkpoint.
        try:
            from tubecli.extensions.codex.manager import codex_manager
            from tubecli.extensions.content_video.pipeline import purge_task_files

            codex_manager.on_delete("content_video.", purge_task_files)
        except Exception as e:
            logger.warning(f"[ContentVideo] could not register the delete hook: {e}")

        # Thẻ video đã lên Google Drive tô xanh nút Drive nhờ dấu trên task (ghi lúc tải xong). Task đã tải TRƯỚC bản
        # này chưa có dấu: đọc checkpoint một lần — sau đó mỗi task mang khoá "drive" nên không đọc lại (16/9/2026).
        global _DRIVE_MARKS_DONE
        if not _DRIVE_MARKS_DONE:
            _DRIVE_MARKS_DONE = True
            try:
                from tubecli.extensions.content_video.pipeline import backfill_drive_marks

                n = backfill_drive_marks()
                if n:
                    logger.info(f"[ContentVideo] marked {n} video task(s) already saved to Google Drive")
            except Exception as e:
                logger.warning(f"[ContentVideo] could not mark tasks already saved to Drive: {e}")
            # Bảng việc (25/9/2026): task cũ chưa có tên thật/thông số → đọc payload + checkpoint một lần.
            try:
                from tubecli.extensions.content_video.pipeline import backfill_task_meta

                n = backfill_task_meta()
                if n:
                    logger.info(f"[ContentVideo] filled title/meta for {n} older video task(s)")
            except Exception as e:
                logger.warning(f"[ContentVideo] could not fill title/meta of older tasks: {e}")
            # Bảng việc realtime (11/10/2026): task cũ có meta nhưng chưa biết tập Studio → đọc checkpoint một lần.
            try:
                from tubecli.extensions.content_video.pipeline import backfill_episode_meta

                n = backfill_episode_meta()
                if n:
                    logger.info(f"[ContentVideo] filled episode id for {n} older video task(s)")
            except Exception as e:
                logger.warning(f"[ContentVideo] could not fill episode ids of older tasks: {e}")

        # Một chip trong tab Kỹ năng của agent. Verb thì vô hình — nó nổ khi model
        # quyết định, nên chủ máy không nhìn thấy agent có khả năng này và cũng
        # không tắt được. Skill là một dòng trong kho: hiện thành chip, chủ tự tick
        # cho từng agent, và `commands` sửa được ngay trên giao diện.
        try:
            from tubecli.extensions.content_video.skills import register_skills

            stats = register_skills()
            logger.info(f"[ContentVideo] skills {stats}")
        except Exception as e:
            logger.warning(f"[ContentVideo] could not register skills: {e}")

    def get_routes(self):
        from tubecli.extensions.content_video.routes import router, youtube_router

        return [router, youtube_router]

    def get_skill_md(self) -> Optional[str]:
        path = os.path.join(self.extension_dir, "SKILL.md")
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as f:
                return f.read()
        return None

    def get_telegram_actions(self) -> Dict[str, Any]:
        return {
            "content_video_run": self._action_run,
            "content_video_capabilities": self._action_capabilities,
        }

    # ── Verbs (flat payloads only) ───────────────────────────────

    async def _action_capabilities(self, action_data: dict, context: dict) -> str:
        import asyncio

        from tubecli.extensions.content_video.capabilities import capability_report

        return await asyncio.to_thread(capability_report, True)

    async def _action_run(self, action_data: dict, context: dict) -> str:
        """Queue a content video for the agent that is speaking.

        The agent comes from the dispatcher's context, never from the model's
        JSON: a verb may only spend an agent's corpus and keys on that agent's
        own behalf.
        """
        import asyncio

        from tubecli.extensions.content_video.pipeline import create_digest_task, queued_reply

        agent = context.get("agent") or {}
        agent_id = str(agent.get("id") or "")
        if not agent_id:
            return "❌ No agent in this conversation — run this from an agent's chat."

        sources = _urls(action_data.get("sources") or action_data.get("urls") or action_data.get("url"))
        options = {k: action_data[k] for k in _PASSTHROUGH if action_data.get(k) not in (None, "")}
        origin = {
            "chat_id": context.get("chat_id", ""),
            "token": context.get("token", ""),
            "agent_id": agent_id,
            "group_ids": [str(g) for g in (context.get("group_ids") or [])],
        }
        try:
            # codex_manager takes an RLock and writes a file: keep it off the loop.
            task = await asyncio.to_thread(
                create_digest_task, agent_id, options, "brain", origin, sources)
        except Exception as e:
            logger.error(f"[ContentVideo] queueing failed: {e}", exc_info=True)
            return f"❌ Could not queue the content video: {e}"
        return queued_reply(task)


extension_instance = ContentVideoExtension()
