# -*- coding: utf-8 -*-
"""Dọn ô review — đợt 2 (28/11/2026, agent quản lý contabo sau khi chạy thử .251).

Run:  PYTHONIOENCODING=utf-8 python -X utf8 tests/board_triage2_test.py

  D. close-duplicates so theo KHOÁ chủ đề (kho từ khoá / câu tìm kiếm gốc / câu Kinh Thánh / tiêu đề giống hệt / pipeline
     tự báo), không theo độ giống tiêu đề: «Protein ab 60…» ≠ «Ballaststoffe ab 60…» (cặp thật trên contabo); bản đã đăng
     chỉ gắn nhãn, không bao giờ đóng
  G. từ cấm (deny_terms) trên kịch bản: chỉ soi tiêu đề + đoạn mở đầu, theo nguyên từ, không phân biệt hoa thường; thân bài
     để model chấm — model được báo danh sách chủ đề kênh tránh; «markets» trong cảnh chợ thời Kinh Thánh không bắn
  A. tạm dừng / tắt lịch agent: ghi ai, lúc nào, vì sao — GET /codex/autopublish hiện (paused_by, why_not); chủ kênh bỏ tick
     «Channel not verified» ⇒ lần tải hỏng sau KHÔNG tự tick lại

Kho tạm, agent giả, model giả — không đụng dữ liệu thật, không gọi mạng.
"""
import datetime
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except AttributeError:
    pass

ROOT = Path(__file__).resolve().parent.parent
TMP = tempfile.mkdtemp(prefix="board-triage2-")
import tubecli.extensions.content_video.niche_memory as NM  # noqa: E402

NM._store_path = lambda: Path(TMP) / "niche_memory.json"
NM.seed_from_tasks = lambda *a, **k: 0
NM._task_alive = lambda task_id: True
import tubecli.extensions.codex.manager as CMod  # noqa: E402

CMod.CODEX_DATA_DIR = TMP
CMod.TASKS_FILE = os.path.join(TMP, "tasks.json")
CMod.EVENTS_DIR = os.path.join(TMP, "events")
cm = CMod.CodexManager()
cm.notifications_enabled = False
cm.post_to_chat = lambda *a, **k: None
CMod.codex_manager = cm

from tubecli.extensions.content_video import autopublish as AP  # noqa: E402
from tubecli.extensions.content_video import board_triage as BT  # noqa: E402
from tubecli.extensions.content_video import publish_jobs as PJ  # noqa: E402

PJ._store_path = lambda: Path(TMP) / "publish_jobs.json"
AP._store_path = lambda: Path(TMP) / "autopublish.json"

failures = []
checks = 0


def check(label, ok, detail=""):
    global checks
    checks += 1
    print(("  ok   " if ok else "  FAIL ") + label + ("" if ok else f" — {str(detail)[:300]}"))
    if not ok:
        failures.append(f"{label}: {detail}")


VIDEO = os.path.join(TMP, "v.mp4")
Path(VIDEO).write_bytes(b"\0" * 32)


def ago(days):
    return (datetime.datetime.now().astimezone() - datetime.timedelta(days=days)).isoformat()


def mk(title, agent="agA", status="review", result="", ck=None, days=2, meta=None):
    t = cm.create_task(goal="g", title=title, created_by="autopublish", assignee_type="agent", assignee_id=agent,
                       assignee_name=agent, approval_required=False, lane="video")
    tid = t["id"]
    cm.append_event(tid, "log", "kind", actor="test", data={"kind": "content_video.auto"})
    cm.set_meta(tid, dict({"kind": "content_video.auto"}, **(meta or {})))
    if ck:
        cm.append_event(tid, "log", "checkpoint", actor="test", data={"checkpoint": ck})
    with cm._lock:
        cm._tasks[tid].update(status=status, result=result, finished_at=ago(days), updated_at=ago(days))
        cm._save()
    return cm.get_task(tid)


def st(tid):
    return (cm.get_task(tid) or {}).get("status")


print("── D. trùng chủ đề theo khoá ─────────────────────────────")
prot = mk("Protein ab 60: Was im Körper passiert und was Studien zeigen", days=40)
ball = mk("Ballaststoffe ab 60: Was im Körper passiert", days=40)
voll = mk("Vollkornbrot ab 60: Was im Körper passiert", days=40)
check("D0 (đối chứng) phép so độ giống cũ coi Protein ≈ Ballaststoffe", NM.same_cluster(prot["title"], ball["title"]))
check("D1 «ab 60» KHÔNG phải câu Kinh Thánh", BT._bible_refs("Protein ab 60") == []
      and BT._bible_refs("Seek First: Matthew 6:33") == [("matthew", 6, 33, 33)])
scan = {h["id"]: h for h in BT.scan_duplicates()}
check("D2 Protein / Ballaststoffe / Vollkornbrot ab 60 ⇒ KHÔNG trùng nhau", not ({prot["id"], ball["id"], voll["id"]} & set(scan)),
      [scan[x]["reason"] for x in scan])
for tid in list(cm._tasks):
    with cm._lock:
        cm._tasks[tid]["status"] = "cancelled"
cm._save()
b1 = mk("The Quiet Morning Habit", meta={"bank_topic": "motivational story about worrying too much in simple English"},
        days=6)
b2 = mk("Maya and the Kettle", meta={"bank_topic": "Motivational story about worrying too much, in simple English!"},
        days=3)
k1 = mk("What Does Salt of the Earth Mean", meta={"topic_query": "what does salt of the earth mean matthew"}, days=6)
k2 = mk("Salty Christians Today", meta={"topic_query": "What does «salt of the earth» mean Matthew?"}, days=3)
r1 = mk("Ask, Seek, Knock: What Jesus Really Meant in Matthew 7", days=6)
r2 = mk("Ask, Seek, Knock: What Matthew 7:7 Really Means", days=3)
r3 = mk("Do Unto Others: What Matthew 7:12 Really Means", days=2)
s1 = mk("You Are the Light of the World", days=5)
s2 = mk("Light that cannot be hidden", result="⚠ DUPLICATE TOPIC — «x» was already made as task #%d" % s1["seq"],
        days=1)
diff1 = mk("How to Stop Overthinking: Maya's One Small Step", days=6)
diff2 = mk("Stop Overthinking: Take One Small Step Tonight", days=3)
scan = {h["id"]: h for h in BT.scan_duplicates()}
check("D3 cùng chủ đề kho từ khoá (viết khác dấu câu) ⇒ trùng", scan.get(b2["id"], {}).get("duplicate_of") == b1["seq"]
      and "keyword bank" in scan[b2["id"]]["reason"], scan.get(b2["id"]))
check("D4 cùng câu tìm kiếm gốc ⇒ trùng", scan.get(k2["id"], {}).get("duplicate_of") == k1["seq"]
      and "search keyword" in scan[k2["id"]]["reason"], scan.get(k2["id"]))
check("D5 cùng câu Kinh Thánh (Matthew 7 ≈ 7:7) ⇒ trùng", scan.get(r2["id"], {}).get("duplicate_of") == r1["seq"]
      and "Bible passage" in scan[r2["id"]]["reason"], scan.get(r2["id"]))
check("D6 câu khác (7:12) ⇒ không trùng", r3["id"] not in scan)
check("D7 pipeline tự báo «already made as task #n» ⇒ trùng", scan.get(s2["id"], {}).get("duplicate_of") == s1["seq"],
      scan.get(s2["id"]))
check("D8 tiêu đề chỉ GIỐNG (không cùng khoá) ⇒ không trùng", diff2["id"] not in scan and diff1["id"] not in scan,
      scan.get(diff2["id"]))
p_old = mk("Seek First: What Matthew 6:33 Really Means", status="done", days=9,
           ck={"published": {"video_id": "AAAAAAAAAAA", "url": "https://youtu.be/AAAAAAAAAAA"}})
p_new = mk("Seek First the Kingdom: Matthew 6:33 Explained", days=2,
           ck={"published": {"video_id": "BBBBBBBBBBB", "url": "https://youtu.be/BBBBBBBBBBB"}})
dry = BT.bulk_close_duplicates(dry_run=True)
row = next((h for h in dry["tasks"] if h["id"] == p_new["id"]), None)
check("D9 bản đã đăng trùng bản đăng trước ⇒ có trong danh sách, published=true", row and row["published"]
      and row["duplicate_of"] == p_old["seq"], row)
check("D10 …dry_run would_close KHÔNG có bản đã đăng", p_new["seq"] not in dry["would_close"], dry["would_close"])
real = BT.bulk_close_duplicates(actor="contabo-agent", include_rendered=True)
check("D11 chạy thật (kể cả include_rendered): bản đã đăng chỉ gắn nhãn, vẫn review",
      st(p_new["id"]) == "review" and f"DUPLICATE_OF #{p_old['seq']}" in cm.labels_of(cm.get_task(p_new["id"])), real)
check("D12 …các bản trùng chưa đăng thì đóng", all(st(x["id"]) == "cancelled" for x in (b2, k2, r2, s2)),
      [st(x["id"]) for x in (b2, k2, r2, s2)])

print("── G. từ cấm trên kịch bản ───────────────────────────────")
from tubecli.core import niche as N  # noqa: E402

PROMPTS = []
N._ask = lambda agent, model, prompt: (PROMPTS.append(prompt), '{"score": 9, "reason": "on niche"}')[1]
N.clear_cache()
cfg = dict(N.DEFAULTS, enabled=True, niche_description="Bible passages explained", must_relate_to=["Bible"],
           deny_terms=["markets", "stock market"], min_niche_score=7, gate_model="fake-model")
title = "Jesus Clears the Temple: What John 2 Really Means"
body = ("Jesus walks into the temple courts in Jerusalem before Passover. " * 9
        + "The courts were full of noisy markets where sellers traded doves and cattle, and money changers sat at "
          "their tables. Jesus made a whip of cords and drove them out. " * 3)
script = f"TITLE: {title}\n{body}"
opening = N.opening(body)
check("G1 opening(): ≤ 500 ký tự, cắt ở cuối câu", len(opening) <= 500 and opening.endswith("."), opening[-40:])
check("G2 (đối chứng) soi cả bài thì «markets» bắn", N.deny_hit(cfg, script) == "markets")
r = N.niche_gate(None, script, kind="title and script", cfg=cfg, deny_text=f"{title}\n{opening}")
check("G3 chỉ soi tiêu đề + mở đầu ⇒ không bắn, model chấm thân bài", r["pass"] and r["deny"] == "" and r["score"] == 9, r)
check("G4 model được báo chủ đề kênh tránh (chấm theo nghĩa)", PROMPTS and "TOPICS THE CHANNEL AVOIDS: markets, stock market"
      in PROMPTS[-1], PROMPTS[-1][:400] if PROMPTS else PROMPTS)
r = N.niche_gate(None, "TITLE: Bible and the Stock Market\nx", cfg=cfg, deny_text="Bible and the Stock Market\nx")
check("G5 từ cấm trong TIÊU ĐỀ vẫn chặn ngay (không hỏi model)", not r["pass"] and r["deny"] == "stock market", r)
r = N.niche_gate(None, "TITLE: t\nIn today's MARKETS, gold is up.", cfg=cfg, deny_text="t\nIn today's MARKETS, gold is up.")
check("G6 nguyên từ, không phân biệt hoa thường", r["deny"] == "markets", r)
check("G7 «market» (số ít) không khớp «markets»; «supermarkets» không khớp",
      N.deny_hit(cfg, "the market square") == "" and N.deny_hit(cfg, "supermarkets nearby") == "")
src = (ROOT / "tubecli/extensions/content_video/pipeline.py").read_text(encoding="utf-8")
check("G8 bước kiểm kịch bản truyền deny_text = tiêu đề + đoạn mở đầu",
      'deny_text=f"{title}\\n{N.opening(script)}"' in src)
check("G9 cache phân biệt danh sách từ cấm", N._key(cfg, "k", "x") != N._key(dict(cfg, deny_terms=[]), "k", "x"))

print("── A. ai tạm dừng / tắt lịch; cờ kênh chưa xác minh ──────")
AGENTS = {}


class _Mgr:
    def get(self, aid):
        return AGENTS.get(aid)

    def update(self, aid, **f):
        a = AGENTS.get(aid)
        if a:
            for k, v in f.items():
                setattr(a, k, v)
        return a


from tubecli.core import agent as AgentMod  # noqa: E402

AgentMod.agent_manager = _Mgr()
AGENTS["ag1"] = SimpleNamespace(id="ag1", name="Deep Biblical", schedule_enabled=True, auto_publish=True,
                                auto_video=True, publish_unverified=True, publish_max_per_day=2, publish_method="script",
                                publish_profile="", publish_channel_name="Deep Biblical Echoes", publish_when="now",
                                publish_slots="", publish_token_id="", publish_channel_id="")
out = AP.pause_agent("ag1", by="claude_connector", reason="duplicate videos every day")
s = AP.status(AGENTS["ag1"])
check("A1 pause_agent ghi ai + vì sao", s["paused_by"].get("by") == "claude_connector"
      and s["paused_by"].get("reason") == "duplicate videos every day" and s["paused_by"].get("via") == "pause", s["paused_by"])
check("A2 /autopublish: schedule_enabled=false, why_not nói ai + vì sao", s["schedule_enabled"] is False
      and "claude_connector" in s["why_not"] and "duplicate videos" in s["why_not"], s["why_not"])
AP.resume_agent("ag1")
s = AP.status(AGENTS["ag1"])
check("A3 resume ⇒ lịch bật lại, hết ghi chú", s["schedule_enabled"] is True and s["paused_by"] == {}, s["paused_by"])
AGENTS["ag1"].schedule_enabled = False
AP.note_schedule("ag1", True, False, "owner", "schedule turned off in the agent settings")
s = AP.status(AGENTS["ag1"])
check("A4 tắt lịch ở trang agent (PUT /agents) ⇒ ghi ai + vì sao, via=schedule", s["paused_by"].get("by") == "owner"
      and s["paused_by"].get("via") == "schedule" and "schedule is off" in s["why_not"], (s["paused_by"], s["why_not"]))
AGENTS["ag1"].schedule_enabled = True
AP.note_schedule("ag1", False, True, "owner")
check("A5 bật lại lịch ⇒ hết ghi chú", AP.status(AGENTS["ag1"])["paused_by"] == {})
ssrc = (ROOT / "tubecli/api/server.py").read_text(encoding="utf-8")
check("A6 PUT /agents gọi note_schedule với người đổi; /pause nhận {reason, by}",
      "_APs.note_schedule(agent_id, was_scheduled" in ssrc and "pause_agent(agent_id, by=_actor_of(request, body), reason=reason)"
      in ssrc)
AP.on_agent_saved("ag1", True, False, by="owner")
AGENTS["ag1"].publish_unverified = False
s = AP.status(AGENTS["ag1"])
check("A7 chủ kênh bỏ tick «Channel not verified» ⇒ nhớ {at, by}", s["channel_unverified_cleared"].get("by") == "owner"
      and AP.unverified_cleared("ag1"), s["channel_unverified_cleared"])
from tubecli.extensions.content_video import pipeline as P  # noqa: E402

state = {"agent": AGENTS["ag1"], "words_capped": True}
ok = P._pause_autopublish(state, {"autopublish": True, "preset": "x"}, 1100.0, mark_agent=True)
check("A8 tải hỏng video 18 phút SAU khi chủ bỏ tick ⇒ KHÔNG tự tick lại", ok and AGENTS["ag1"].publish_unverified is False
      and state.get("unverified_kept_off"), (AGENTS["ag1"].publish_unverified, state))
AP.set_publish("ag1", True, channel_unverified=True, by="owner")
check("A9 chủ tự tick lại ⇒ quên lần bỏ tick", not AP.unverified_cleared("ag1") and AGENTS["ag1"].publish_unverified is True)
AGENTS["ag2"] = SimpleNamespace(**dict(vars(AGENTS["ag1"]), id="ag2", publish_unverified=False))
state = {"agent": AGENTS["ag2"], "words_capped": True}
P._pause_autopublish(state, {"autopublish": True, "preset": "x"}, 1100.0, mark_agent=True)
check("A10 chưa từng bỏ tick ⇒ vẫn tự tick như cũ (tự nhận ra kênh chưa xác minh)",
      AGENTS["ag2"].publish_unverified is True and not state.get("unverified_kept_off"))
AP.set_publish("ag2", True, channel_unverified=False, by="claude_connector")
check("A11 bỏ tick qua PATCH /autopublish cũng được nhớ (by = người gọi)",
      AP.unverified_cleared("ag2").get("by") == "claude_connector", AP.unverified_cleared("ag2"))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
import tubecli.extensions.codex.routes as R  # noqa: E402

app = FastAPI()
app.include_router(R.router)
c = TestClient(app)
AP.set_publish("ag2", True, channel_unverified=True, by="owner")
r = c.patch("/api/v1/codex/autopublish/ag2", json={"channel_unverified": False}, headers={"X-TubeCLI-Agent": "codex_gpt"})
check("A12 PATCH /autopublish qua HTTP: người gọi lấy từ X-TubeCLI-Agent", r.status_code == 200
      and AP.unverified_cleared("ag2").get("by") == "codex_gpt", (r.status_code, r.text[:200], AP.unverified_cleared("ag2")))
j = c.get("/api/v1/codex/autopublish/ag1").json()
check("A13 GET /autopublish có paused_by + channel_unverified_cleared + schedule_enabled",
      all(k in j for k in ("paused_by", "channel_unverified_cleared", "schedule_enabled")), list(j))

print(f"\n{checks - len(failures)}/{checks} passed")
if failures:
    print("\nFAILURES:")
    for f in failures:
        print("  - " + f)
sys.exit(1 if failures else 0)
