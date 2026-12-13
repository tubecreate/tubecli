"""Các route gọi AI không được chạy AI trên vòng sự kiện (11/12/2026).

Máy «ban vinh»: bấm «Sinh theo vai trò» ⇒ generate_routine gọi _call_llm đồng bộ ngay trong
`async def` ⇒ cả server đứng tới khi AI trả, cloud báo «The operation was aborted due to timeout»
và máy hiện offline. Test giả AI chậm 0,6 s (không mạng, không ghi dữ liệu thật — agent_manager
và AI đều là đồ giả) rồi đo: trong lúc route chờ AI, một tác vụ khác trên cùng vòng sự kiện vẫn
chạy đều, và AI chạy ở luồng KHÁC luồng của vòng sự kiện.
"""
import asyncio
import os
import sys
import threading
import time
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tubecli.api import server  # noqa: E402
from tubecli.core import agent as agent_mod  # noqa: E402
from tubecli.core.brain import AgentBrain  # noqa: E402

checks = 0
failures = []


def check(label, ok, detail=""):
    global checks
    checks += 1
    print(("PASS " if ok else "FAIL ") + label + (f" — {detail}" if detail and not ok else ""))
    if not ok:
        failures.append(label)


SLOW = 0.6
seen_threads = []


def slow(*_a, **_k):
    seen_threads.append(threading.get_ident())
    time.sleep(SLOW)


class FakeAgent(SimpleNamespace):
    def to_dict(self):
        return {"id": self.id, "name": self.name}


fake_agent = FakeAgent(id="a1", name="Test", description="", interests=[], allowed_skills=[],
                       history_log=[], persona={}, routine={}, language="en")


async def ticker(stop, gaps):
    last = time.monotonic()
    while not stop.is_set():
        await asyncio.sleep(0.05)
        now = time.monotonic()
        gaps.append(now - last)
        last = now


async def measure(coro_factory):
    stop = asyncio.Event()
    gaps = []
    t = asyncio.create_task(ticker(stop, gaps))
    await asyncio.sleep(0.06)
    loop_thread = threading.get_ident()
    seen_threads.clear()
    res = await coro_factory()
    stop.set()
    await t
    return res, max(gaps or [0]), loop_thread


def main():
    orig_get = agent_mod.agent_manager.get
    orig_seed = server._seed_agent_routine
    orig_llm = AgentBrain._call_llm
    try:
        agent_mod.agent_manager.get = lambda _id: fake_agent

        # 1) generate_routine
        def fake_seed(agent_id):
            slow()
            return {"morning": {"browse_topic": True}}
        server._seed_agent_routine = fake_seed
        res, gap, loop_thread = asyncio.run(measure(lambda: server.generate_agent_routine_endpoint("a1")))
        check("generate_routine returns the routine", res.get("routine") == {"morning": {"browse_topic": True}}, str(res))
        check("generate_routine: loop keeps ticking while AI runs", gap < SLOW * 0.5, f"max gap {gap:.2f}s")
        check("generate_routine: AI ran off the loop thread", seen_threads and seen_threads[0] != loop_thread)

        # 2) Mọi `async def` trong server.py: không được GỌI THẲNG hàm AI đồng bộ
        #    (AgentBrain._call_llm / .chat, _seed_agent_routine, generate_daily_routine…).
        #    Truyền hàm vào asyncio.to_thread(...) / Thread(target=...) thì không tính là gọi.
        import ast
        src = open(server.__file__, encoding="utf-8").read()
        tree = ast.parse(src)
        BLOCKING = {"_call_llm", "chat", "chat_targeted", "_seed_agent_routine", "generate_daily_routine",
                    "check_and_generate_daily_keywords"}
        offenders = []
        for fn in ast.walk(tree):
            if not isinstance(fn, ast.AsyncFunctionDef):
                continue
            for node in ast.walk(fn):
                if not isinstance(node, ast.Call):
                    continue
                f = node.func
                name = f.attr if isinstance(f, ast.Attribute) else getattr(f, "id", "")
                owner = getattr(getattr(f, "value", None), "id", "")
                if name in BLOCKING and (owner in ("AgentBrain", "") or name != "chat"):
                    # hàm lồng sync bên trong async (chạy ở Thread) — bỏ qua
                    inner = [d for d in ast.walk(fn) if isinstance(d, ast.FunctionDef)
                             and d.lineno <= node.lineno <= (d.end_lineno or d.lineno)]
                    if not inner:
                        offenders.append(f"{fn.name}:{node.lineno} {name}")
        check("no async route calls a blocking AI function directly", not offenders, "; ".join(offenders))
        lf = src.replace("\r\n", "\n")
        check("4 async routes hand AI to asyncio.to_thread",
              lf.count("asyncio.to_thread(AgentBrain._call_llm,") == 2
              and "asyncio.to_thread(_seed_agent_routine," in lf
              and "asyncio.to_thread(\n        AgentBrain.chat," in lf)
    finally:
        agent_mod.agent_manager.get = orig_get
        server._seed_agent_routine = orig_seed
        AgentBrain._call_llm = orig_llm

    print(f"\n{checks - len(failures)}/{checks} passed")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
