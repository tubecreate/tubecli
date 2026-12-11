# -*- coding: utf-8 -*-
"""client/connect.sh — lệnh «Connect my computer» trên macOS (5/12/2026).

Sự cố thật: Mac mới chưa có Command Line Tools, lệnh cũ `curl … tubecli_connect.pyw && python3 …` dừng ngay với
«xcode-select: note: No developer tools were found, requesting install» — /usr/bin/python3 chỉ là cái vỏ mở hộp
thoại cài. Có CLT rồi thì python3 lại là 3.9 (TubeCLI cần 3.10+) và install.sh đòi Homebrew.

  S. tĩnh: chạy được trên bash 3.2 của macOS; Python dựng sẵn ghim bản + SHA-256; install.sh gọi pip bằng $PY
  C. thiếu CLT: dry-run nói sẽ mở trình cài và chờ; --no-install ⇒ thoát 3 kèm hướng dẫn; /usr/bin/python3 không bị gọi
  P. thiếu Python: tải bản arm64 / x86_64 đúng máy, qua proxy Trung Quốc khi có; đã có Python 3.10+ thì dùng luôn
  I. cài thật từ một gói giả (file://, không gọi mạng): kiểm SHA-256, giải nén vào ~/.tubecli/python, đánh dấu
     EXTERNALLY-MANAGED (install.sh dựng venv riêng), PATH bắt đầu bằng Python đó, client chạy kèm mã; sai mã băm ⇒ dừng
  L. Linux: không đụng tới CLT, dùng python3 sẵn có

Run:  python tests/client_connect_sh_test.py   (exit 0 = pass). Không gọi mạng, không ghi ngoài thư mục tạm.
"""
import hashlib
import io
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "client" / "connect.sh"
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
        print(f"[FAIL] {name} -> {str(detail)[:400]}")


BASH = None
for cand in (os.environ.get("BASH_EXE"), r"C:\Program Files\Git\bin\bash.exe", "/bin/bash", "/usr/bin/bash"):
    if cand and os.path.isfile(cand):
        BASH = cand
        break

src = SCRIPT.read_text(encoding="utf-8").replace("\r\n", "\n")
print("── S. tĩnh ──")
for pat, why in ((r"declare\s+-A", "mảng kết hợp"), (r"\$\{[A-Za-z_]+,,\}", "${x,,}"), (r"\$\{[A-Za-z_]+\^\^\}", "${x^^}"),
                 (r"\bmapfile\b|\breadarray\b", "mapfile"), (r"&>>", "&>>")):
    code = "\n".join(ln for ln in src.split("\n") if not ln.lstrip().startswith("#"))
    check(f"S1 không dùng {why} (bash 3.2 của macOS không có)", not re.search(pat, code))
check("S2 Python dựng sẵn ghim bản 20261110 / 3.12.16 + mã băm cả arm64 lẫn x86_64",
      'PBS_TAG="20261110"' in src and 'PBS_PY="3.12.16"' in src
      and "e956e60bc9465d577ef8062059aa05cd3a2665b4b8678a2ed24e432368330b8f" in src
      and "83f2922437e6d546d0fcdb8c11f150a8e52787e8d9ea8651b1974e20908eb1bc" in src)
check("S3 chạy client bằng exec (stdin vẫn là terminal)", 'exec "$PY" "$@"' in src)
inst = (ROOT / "install.sh").read_text(encoding="utf-8").replace("\r\n", "\n")
check("S4 install.sh gọi pip bằng \"${PY:-python3}\" (Mac: python3 = 3.9 của Apple)",
      '"${PY:-python3}" -m pip install -e . 2>&1 | tee "$PIP_LOG"' in inst
      and '"${PY:-python3}" -m pip install --upgrade pip' in inst and "\npython3 -m pip install" not in inst)

if not BASH:
    print("SKIP: không có bash trên máy này")
    print(f"\n{PASS} passed, {FAIL} failed")
    sys.exit(1 if FAIL else 0)

TMP = Path(tempfile.mkdtemp(prefix="connect-sh-"))
HOME = TMP / "home"
HOME.mkdir()
EMPTY_BIN = TMP / "emptybin"
EMPTY_BIN.mkdir()
SYS_PATH = "/usr/bin:/usr/bin/core_perl:/mingw64/bin:/bin"


def fake_python(path: Path, ver="3.12.16"):
    path.parent.mkdir(parents=True, exist_ok=True)
    major, minor = ver.split(".")[:2]
    path.write_text("#!/bin/sh\n"
                    "case \"$*\" in\n"
                    f"  *'version_info[:3]'*) echo {ver} ;;\n"
                    f"  *version_info*) echo {int(major) * 100 + int(minor)} ;;\n"
                    "  *) echo \"FAKEPY $*\" ;;\n"
                    "esac\n", encoding="utf-8", newline="\n")
    os.chmod(path, 0o755)


def run(args, **env):
    e = {"HOME": str(HOME), "PATH": env.pop("PATH", f"{EMPTY_BIN}:{SYS_PATH}"), "TERM": "dumb"}
    e.update({k: str(v) for k, v in env.items()})
    p = subprocess.run([BASH, str(SCRIPT)] + list(args), capture_output=True, text=True, encoding="utf-8",
                       errors="replace", env=e, timeout=120)
    return p.returncode, (p.stdout or "") + (p.stderr or "")


def bash_path(p: Path) -> str:
    s = str(p).replace("\\", "/")
    m = re.match(r"^([A-Za-z]):/(.*)$", s)
    return f"/{m.group(1).lower()}/{m.group(2)}" if (m and os.name == "nt") else s


PYH = HOME / ".tubecli" / "python"
CLIENT = TMP / "tubecli_connect.pyw"
CLIENT.write_text("print('client')\n", encoding="utf-8")

print("── C. thiếu Command Line Tools ──")
rc, out = run(["--code", "ABC123", "--dry-run"], TUBECLI_FAKE_UNAME="Darwin", TUBECLI_FAKE_ARCH="arm64",
              TUBECLI_FAKE_CLT="0", TUBECLI_PY_HOME=bash_path(PYH))
check("C1 dry-run: sẽ mở trình cài CLT rồi chờ", rc == 0 and "would run: xcode-select --install" in out, out)
check("C2 …rồi tải Python 3.12.16 bản arm64 (aarch64)", "would download Python 3.12.16" in out
      and "aarch64-apple-darwin-install_only.tar.gz" in out and "e956e60bc946" in out, out)
check("C3 …rồi chạy client bằng Python đó, kèm mã", re.search(r"would run: \S*\.tubecli/python/bin/python3 \S*tubecli_connect\.py --code=ABC123", out), out)
check("C4 …PATH bắt đầu bằng Python đó (install.sh chọn đúng nó)", re.search(r"PATH starts with: \S*\.tubecli/python/bin", out), out)
rc, out = run(["--code", "ABC123", "--no-install"], TUBECLI_FAKE_UNAME="Darwin", TUBECLI_FAKE_ARCH="arm64",
              TUBECLI_FAKE_CLT="0", TUBECLI_PY_HOME=bash_path(PYH))
check("C5 --no-install + thiếu CLT ⇒ thoát 3, chỉ cách xcode-select --install", rc == 3 and "xcode-select --install" in out, (rc, out))
stub_bin = TMP / "stubbin"
stub = stub_bin / "python3"
stub_bin.mkdir()
stub.write_text("#!/bin/sh\necho CALLED >> \"$HOME/stub_called\"\necho 309\n", encoding="utf-8", newline="\n")
os.chmod(stub, 0o755)
rc, out = run(["--dry-run"], TUBECLI_FAKE_UNAME="Darwin", TUBECLI_FAKE_ARCH="x86_64", TUBECLI_FAKE_CLT="0",
              TUBECLI_PY_HOME=bash_path(PYH), PATH=f"{bash_path(stub_bin)}:{SYS_PATH}")
check("C6 x86_64 ⇒ tải bản x86_64 + đúng mã băm", "x86_64-apple-darwin-install_only.tar.gz" in out and "83f2922437e6" in out, out)

print("── P. đã có Python ──")
hb = TMP / "brew" / "bin"
fake_python(hb / "python3.12")
rc, out = run(["--code", "Z9", "--dry-run", "--client-path", bash_path(CLIENT)], TUBECLI_FAKE_UNAME="Darwin",
              TUBECLI_FAKE_ARCH="arm64", TUBECLI_FAKE_CLT="1", TUBECLI_PY_HOME=bash_path(PYH),
              PATH=f"{bash_path(hb)}:{SYS_PATH}")
check("P1 có python3.12 trong PATH ⇒ dùng luôn, không tải gì", rc == 0 and "Python 3.12.16 found" in out
      and "would download Python" not in out and "xcode-select" not in out, out)
check("P2 …chạy client cục bộ kèm mã", re.search(r"would run: \S*python3\.12 \S*tubecli_connect\.pyw --code=Z9", out), out)
old = TMP / "old" / "bin"
fake_python(old / "python3", "3.9.6")
rc, out = run(["--dry-run", "--gh-proxy", "https://gh-proxy.com/"], TUBECLI_FAKE_UNAME="Darwin", TUBECLI_FAKE_ARCH="arm64",
              TUBECLI_FAKE_CLT="1", TUBECLI_PY_HOME=bash_path(PYH), PATH=f"{bash_path(old)}:{SYS_PATH}")
check("P3 chỉ có Python 3.9 (của Apple) ⇒ vẫn tải bản 3.12", "would download Python 3.12.16" in out, out)
check("P4 proxy Trung Quốc ⇒ link GitHub đi qua proxy", "https://gh-proxy.com/https://github.com/astral-sh/" in out
      and "https://gh-proxy.com/https://raw.githubusercontent.com/tubecreate/tubecli/main/client/tubecli_connect.pyw" in out, out)

print("── I. cài thật từ gói giả ──")
pkg_root = TMP / "pkg"
fake_python(pkg_root / "python" / "bin" / "python3")
(pkg_root / "python" / "lib" / "python3.12").mkdir(parents=True)
archive = TMP / "cpython.tar.gz"
with tarfile.open(archive, "w:gz") as tf:
    tf.add(pkg_root / "python", arcname="python")
sha = hashlib.sha256(archive.read_bytes()).hexdigest()
# curl của Git Bash là bản Windows: cần file:///C:/…; trên Mac / Linux là file:///tmp/…
FILE_URL = "file:///" + str(archive).replace("\\", "/").lstrip("/")
rc, out = run(["--code", "QWE987", "--client-path", bash_path(CLIENT)], TUBECLI_FAKE_UNAME="Darwin",
              TUBECLI_FAKE_ARCH="arm64", TUBECLI_FAKE_CLT="1", TUBECLI_PY_HOME=bash_path(PYH),
              TUBECLI_PBS_URL=FILE_URL, TUBECLI_PBS_SHA=sha)
check("I1 tải + kiểm mã băm + giải nén vào ~/.tubecli/python", rc == 0 and "Python 3.12.16 installed" in out
      and (PYH / "bin" / "python3").is_file(), (rc, out))
check("I2 đánh dấu EXTERNALLY-MANAGED (pip từ chối ⇒ install.sh dựng venv riêng)",
      (PYH / "lib" / "python3.12" / "EXTERNALLY-MANAGED").is_file())
check("I3 chạy client bằng Python vừa cài, kèm mã", re.search(r"FAKEPY \S*tubecli_connect\.pyw --code=QWE987", out), out)
check("I4 không để lại thư mục tạm", not Path(str(PYH) + ".new").exists())
rc, out = run(["--code", "QWE987", "--client-path", bash_path(CLIENT)], TUBECLI_FAKE_UNAME="Darwin",
              TUBECLI_FAKE_ARCH="arm64", TUBECLI_FAKE_CLT="1", TUBECLI_PY_HOME=bash_path(PYH))
check("I5 lần chạy sau: dùng luôn Python đã cài, không tải lại", rc == 0 and "would download" not in out
      and "downloading Python" not in out and "FAKEPY" in out, out)
shutil.rmtree(PYH, ignore_errors=True)
rc, out = run(["--code", "QWE987", "--client-path", bash_path(CLIENT)], TUBECLI_FAKE_UNAME="Darwin",
              TUBECLI_FAKE_ARCH="arm64", TUBECLI_FAKE_CLT="1", TUBECLI_PY_HOME=bash_path(PYH),
              TUBECLI_PBS_URL=FILE_URL, TUBECLI_PBS_SHA="0" * 64)
check("I6 sai mã băm ⇒ dừng (thoát 2), không cài gì", rc == 2 and "checksum" in out and not PYH.exists(), (rc, out))

print("── L. Linux ──")
lin = TMP / "lin" / "bin"
fake_python(lin / "python3", "3.8.10")
rc, out = run(["--code", "L1", "--dry-run"], TUBECLI_FAKE_UNAME="Linux", TUBECLI_FAKE_ARCH="x86_64",
              TUBECLI_PY_HOME=bash_path(PYH), PATH=f"{bash_path(lin)}:{SYS_PATH}")
check("L1 Linux: không đụng CLT, không tải Python, dùng python3 sẵn có", rc == 0 and "xcode" not in out
      and "would download Python" not in out and re.search(r"would run: \S*python3 \S*tubecli_connect\.py --code=L1", out), out)

shutil.rmtree(TMP, ignore_errors=True)
print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
