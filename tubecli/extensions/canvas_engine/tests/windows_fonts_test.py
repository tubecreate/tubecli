# -*- coding: utf-8 -*-
"""Phông của bộ dựng canvas trên Windows (16/12/2026).

Đo trên máy dev: canvas_renderer.js đặt PANGOCAIRO_BACKEND=fc / FONTCONFIG_FILE bằng process.env bên trong node, thư viện C
của node-canvas 3.2.3 không thấy → MỌI chữ (Be Vietnam Pro, phông fonts.json, cả Tahoma) ra cùng một phông dự phòng «Sans».
video_encoder.windows_font_env đặt sẵn từ tiến trình cha. Kiểm:
  1. Windows: thêm 3 biến + ghi fonts.conf (static/ + phông Windows + cachedir + bí danh sans-serif → Be Vietnam Pro)
  2. Không phải Windows / env đã có FONTCONFIG_FILE (Content Studio đặt riêng cho bộ cảnh có phông) → giữ nguyên
  3. render_and_encode dùng nó cho mọi tiến trình node
  4. (chỉ Windows có Node + node-canvas) đo thật: có env → Be Vietnam Pro khác phông dự phòng; không có → trùng
Run:  python tubecli/extensions/canvas_engine/tests/windows_fonts_test.py      (exit 0 = pass)
"""
import glob
import os
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
HERE = os.path.dirname(os.path.abspath(__file__))
RENDERER = os.path.join(os.path.dirname(HERE), "renderer")
sys.path.insert(0, os.path.join(RENDERER, "engines"))
sys.path.insert(0, RENDERER)

import video_encoder as VE  # noqa: E402

passed = failed = 0


def check(name, ok, detail=""):
    global passed, failed
    if ok:
        passed += 1
        print(f"[PASS] {name}")
    else:
        failed += 1
        print(f"[FAIL] {name}  {str(detail)[:240]}")


# ── 1-2. hàm ─────────────────────────────────────────────────────────────────────────────────────────────────────────
base = {"PATH": "x", "NODE_PATH": "nm"}
env = VE.windows_font_env(dict(base), RENDERER, platform_nt=True)
conf = env.get("FONTCONFIG_FILE", "")
check("Windows: bật fontconfig từ tiến trình cha", env.get("PANGOCAIRO_BACKEND") == "fc" and conf.endswith("fonts.conf")
      and env.get("FONTCONFIG_PATH") == os.path.dirname(conf) and env["NODE_PATH"] == "nm", env)
xml = open(conf, encoding="utf-8").read() if os.path.isfile(conf) else ""
st = os.path.abspath(os.path.join(RENDERER, "static")).replace("\\", "/")
check("fonts.conf: static/ + phông Windows + cachedir + sans-serif → Be Vietnam Pro",
      f"<dir>{st}</dir>" in xml and "/Fonts</dir>" in xml and "<cachedir>" in xml
      and "<family>sans-serif</family><prefer><family>Be Vietnam Pro</family>" in xml, xml)
check("cùng thư mục với setupFontconfig của bộ dựng (os.tmpdir()/edu_fontconfig_cache)",
      os.path.basename(os.path.dirname(conf)) == "edu_fontconfig_cache")
check("không đè env gốc (trả bản sao)", "FONTCONFIG_FILE" not in base)
check("không phải Windows → giữ nguyên", VE.windows_font_env(dict(base), RENDERER, platform_nt=False) == base)
mine = dict(base, FONTCONFIG_FILE="C:/studio/kit.conf", PANGOCAIRO_BACKEND="fc")
check("env đã có FONTCONFIG_FILE (Studio, người dùng) → giữ nguyên",
      VE.windows_font_env(dict(mine), RENDERER, platform_nt=True) == mine)
js = open(os.path.join(RENDERER, "engines", "canvas_renderer.js"), "rb").read().decode("utf-8", "replace")
check("bộ dựng vẫn ghi cùng tên thư mục cache", "'edu_fontconfig_cache'" in js)

# ── 3. render_and_encode ─────────────────────────────────────────────────────────────────────────────────────────────
src = open(VE.__file__, encoding="utf-8").read()
i = src.index("async def render_and_encode(")
body = src[i:src.index("async def _drain_stderr(")]
check("render_and_encode đặt env phông ngay sau NODE_PATH", 'env["NODE_PATH"] = str(node_modules)\n' in body
      and "env = windows_font_env(env, ext_dir)" in body
      and body.index("env = windows_font_env(env, ext_dir)") < body.index("T2_TEMPLATE_CACHE"))

# ── 4. đo thật (Windows + Node + node-canvas) ────────────────────────────────────────────────────────────────────────
nm = next((p for p in [os.path.join(RENDERER, "node_modules"), os.environ.get("T2STUDIO_NODE_MODULES", "")]
           + glob.glob("C:/tubecreate-vue/tubecli/tubecli/extensions/canvas_engine/renderer/node_modules")
           if p and os.path.isdir(os.path.join(p, "canvas"))), "")
if os.name == "nt" and nm:
    probe = os.path.join(tempfile.mkdtemp(prefix="fontprobe_"), "probe.js")
    open(probe, "w", encoding="utf-8").write(
        "const {createCanvas}=require('canvas');const x=createCanvas(10,10).getContext('2d');"
        "const w=f=>{x.font=f;return x.measureText('Amount shows 1234').width.toFixed(1);};"
        "console.log(JSON.stringify({bvp:w('60px \"Be Vietnam Pro\"'),none:w('60px \"No Such Font Zz\"')}));")

    def measure(e):
        r = subprocess.run(["node", probe], capture_output=True, text=True, env=e, timeout=180)
        line = [l for l in r.stdout.splitlines() if l.startswith("{")]
        import json
        return json.loads(line[-1]) if line else {}

    plain = {k: v for k, v in os.environ.items() if k not in ("FONTCONFIG_FILE", "FONTCONFIG_PATH", "PANGOCAIRO_BACKEND")}
    plain["NODE_PATH"] = nm
    fixed = VE.windows_font_env(dict(plain), RENDERER)
    a, b = measure(plain), measure(fixed)
    print("   không env:", a, "| có env:", b)
    check("đo thật: có env → Be Vietnam Pro khác phông dự phòng", b and b["bvp"] != b["none"], b)
    check("đo thật: không env → Be Vietnam Pro trùng phông dự phòng (lỗi cũ)", a and a["bvp"] == a["none"], a)
else:
    print("[SKIP] đo thật — cần Windows + node-canvas")

print(f"\n{passed} pass, {failed} fail")
sys.exit(1 if failed else 0)
