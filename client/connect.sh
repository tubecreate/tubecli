#!/bin/bash
# TubeCLI - macOS / Linux bootstrap for the pairing client (5/12/2026).
#
# WHY: the one-line "Connect my computer" command for macOS used to download client/tubecli_connect.pyw and run
# `python3` directly. On a Mac without Apple's Command Line Tools, /usr/bin/python3 and /usr/bin/git are only
# stubs: calling them opens the "install developer tools" dialog and the command stops with
# "xcode-select: note: No developer tools were found, requesting install". Even with the tools, their python3 is
# 3.9 and TubeCLI needs 3.10+, and install.sh wanted Homebrew. This script does what a person would do first:
#   1. macOS: make sure the Command Line Tools are there (git, compilers) - open Apple's installer and WAIT for it
#   2. find a real Python 3.10+; none on a Mac -> download a ready-made CPython 3.12 into ~/.tubecli/python
#      (no admin password, no Homebrew; checked against its SHA-256)
#   3. download the connector and start it with the pairing code, with that Python first on PATH, so the
#      TubeCLI installer it runs (install.sh) picks the same Python
#
# Usage - exactly what TubeCLI Cloud prints (stdin stays the terminal, so the connector can still ask questions):
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/tubecreate/tubecli/main/client/connect.sh)" -- --code XXXXXX
# Options:
#   --code X         pairing code shown by TubeCLI Cloud (passed through as --code=)
#   --gh-proxy URL   mainland China: prefix for GitHub URLs (https://gh-proxy.com/); also exported as TUBECLI_GH_PROXY
#   --client-path P  use a local tubecli_connect.pyw instead of downloading (tests, offline)
#   --no-install     never install anything; fail with a clear message instead
#   --dry-run        print what would happen; install nothing, start nothing
#
# Written for the bash 3.2 that macOS ships: no associative arrays, no ${x,,}, no mapfile.

CODE=""
GH_PROXY="${TUBECLI_GH_PROXY:-}"
CLIENT_PATH=""
NO_INSTALL=0
DRY_RUN=0
while [ $# -gt 0 ]; do
    case "$1" in
        --code) CODE="${2:-}"; shift ;;
        --code=*) CODE="${1#--code=}" ;;
        --gh-proxy) GH_PROXY="${2:-}"; shift ;;
        --gh-proxy=*) GH_PROXY="${1#--gh-proxy=}" ;;
        --client-path) CLIENT_PATH="${2:-}"; shift ;;
        --client-path=*) CLIENT_PATH="${1#--client-path=}" ;;
        --no-install) NO_INSTALL=1 ;;
        --dry-run) DRY_RUN=1 ;;
        --) ;;
        *) echo "[!] Unknown option: $1" >&2 ;;
    esac
    shift
done

RAW="https://raw.githubusercontent.com/tubecreate/tubecli/main/"
# Ready-made CPython (astral-sh/python-build-standalone), pinned with its checksum. Release 20261110.
PBS_TAG="20261110"
PBS_PY="3.12.16"
PBS_SHA_ARM64="e956e60bc9465d577ef8062059aa05cd3a2665b4b8678a2ed24e432368330b8f"
PBS_SHA_X86_64="83f2922437e6d546d0fcdb8c11f150a8e52787e8d9ea8651b1974e20908eb1bc"
PY_HOME="${TUBECLI_PY_HOME:-$HOME/.tubecli/python}"
CLT_WAIT_SEC="${TUBECLI_CLT_WAIT_SEC:-3600}"
# Tests override these two; real runs never set them.
OS_NAME="${TUBECLI_FAKE_UNAME:-$(uname -s)}"
ARCH="${TUBECLI_FAKE_ARCH:-$(uname -m)}"

say()  { printf '%s\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*"; }
fail() { printf '\033[31m%s\033[0m\n' "$1" >&2; exit "${2:-1}"; }

gh() {
    # GitHub URL through the China proxy when one is set.
    if [ -n "$GH_PROXY" ]; then printf '%s%s' "${GH_PROXY%/}/" "$1"; else printf '%s' "$1"; fi
}

# ── 1. Command Line Tools (macOS) ────────────────────────────────────────────
clt_ok() {
    [ -n "${TUBECLI_FAKE_CLT:-}" ] && { [ "$TUBECLI_FAKE_CLT" = "1" ]; return; }
    xcode-select -p >/dev/null 2>&1 && /usr/bin/xcrun --find git >/dev/null 2>&1
}

ensure_clt() {
    [ "$OS_NAME" = "Darwin" ] || return 0
    if clt_ok; then
        say "[OK] Apple Command Line Tools found"
        return 0
    fi
    if [ "$NO_INSTALL" = "1" ]; then
        fail "[!] Apple's Command Line Tools are missing. Run: xcode-select --install - then run this command again." 3
    fi
    if [ "$DRY_RUN" = "1" ]; then
        say "[dry-run] would run: xcode-select --install, then wait for it"
        return 0
    fi
    warn "[*] This Mac needs Apple's Command Line Tools (git and the compilers TubeCLI uses)."
    warn "    A window opens now: click «Install», accept, and wait - it takes 5 to 15 minutes."
    warn "    Keep this Terminal open; TubeCLI continues by itself when the install finishes."
    xcode-select --install >/dev/null 2>&1 || true
    waited=0
    while ! clt_ok; do
        if [ "$waited" -ge "$CLT_WAIT_SEC" ]; then
            fail "[!] The Command Line Tools are still not installed after $((CLT_WAIT_SEC / 60)) minutes. Finish the install (or run: xcode-select --install), then run this command again." 3
        fi
        sleep 10
        waited=$((waited + 10))
        if [ $((waited % 60)) -eq 0 ]; then say "    ... still waiting for the Command Line Tools ($((waited / 60)) min)"; fi
    done
    say "[OK] Command Line Tools installed"
}

# ── 2. Python 3.10+ ──────────────────────────────────────────────────────────
py_ok() {
    # $1 is a real interpreter, 3.10 or newer? Silent.
    local v
    [ -n "$1" ] && [ -x "$1" ] || return 1
    v=$("$1" -c 'import sys; print(sys.version_info[0] * 100 + sys.version_info[1])' 2>/dev/null) || return 1
    [ -n "$v" ] && [ "$v" -ge 310 ]
}

find_python() {
    local c p
    for c in "$PY_HOME/bin/python3" python3.14 python3.13 python3.12 python3.11 python3.10 \
             /opt/homebrew/bin/python3 /usr/local/bin/python3 \
             /Library/Frameworks/Python.framework/Versions/3.14/bin/python3 \
             /Library/Frameworks/Python.framework/Versions/3.13/bin/python3 \
             /Library/Frameworks/Python.framework/Versions/3.12/bin/python3 \
             /Library/Frameworks/Python.framework/Versions/3.11/bin/python3 \
             /Library/Frameworks/Python.framework/Versions/3.10/bin/python3 python3; do
        case "$c" in
            /*) p="$c" ;;
            *) p=$(command -v "$c" 2>/dev/null) || continue ;;
        esac
        # /usr/bin/python3 on a Mac without the tools is the stub that opens the install dialog: never touch it
        # before the tools are there (ensure_clt runs first, so this only matters with --dry-run / --no-install).
        if [ "$OS_NAME" = "Darwin" ] && [ "$p" = "/usr/bin/python3" ] && ! clt_ok; then continue; fi
        if py_ok "$p"; then PY="$p"; return 0; fi
    done
    return 1
}

pbs_url() {
    local a
    # Tests point these at a local archive (file://); real runs never set them.
    if [ -n "${TUBECLI_PBS_URL:-}" ]; then printf '%s' "$TUBECLI_PBS_URL"; return 0; fi
    case "$ARCH" in
        arm64|aarch64) a="aarch64" ;;
        x86_64|amd64) a="x86_64" ;;
        *) return 1 ;;
    esac
    printf '%s' "https://github.com/astral-sh/python-build-standalone/releases/download/${PBS_TAG}/cpython-${PBS_PY}%2B${PBS_TAG}-${a}-apple-darwin-install_only.tar.gz"
}

pbs_sha() {
    if [ -n "${TUBECLI_PBS_SHA:-}" ]; then printf '%s' "$TUBECLI_PBS_SHA"; return 0; fi
    case "$ARCH" in
        arm64|aarch64) printf '%s' "$PBS_SHA_ARM64" ;;
        *) printf '%s' "$PBS_SHA_X86_64" ;;
    esac
}

install_python_mac() {
    local url sha tmp got parent
    url=$(pbs_url) || fail "[!] Unsupported Mac processor: $ARCH" 2
    sha=$(pbs_sha)
    if [ "$DRY_RUN" = "1" ]; then
        say "[dry-run] would download Python $PBS_PY: $(gh "$url")"
        say "[dry-run] would check sha256 $sha and unpack it into $PY_HOME"
        PY="$PY_HOME/bin/python3"
        return 0
    fi
    say "[*] No Python 3.10+ on this Mac - downloading Python $PBS_PY (about 25 MB, no admin password needed)..."
    tmp=$(mktemp -t tubecli-python.XXXXXX) || fail "[!] Cannot create a temporary file" 2
    if ! curl -fL --retry 3 --connect-timeout 20 -o "$tmp" "$(gh "$url")"; then
        rm -f "$tmp"
        fail "[!] Could not download Python. Check the internet connection and run the command again." 2
    fi
    got=$(shasum -a 256 "$tmp" 2>/dev/null | awk '{print $1}')
    if [ "$got" != "$sha" ]; then
        rm -f "$tmp"
        fail "[!] The downloaded Python is damaged (checksum mismatch). Run the command again." 2
    fi
    parent=$(dirname "$PY_HOME")
    mkdir -p "$parent" || fail "[!] Cannot create $parent" 2
    rm -rf "$PY_HOME.new"
    mkdir -p "$PY_HOME.new"
    # The archive holds one top folder "python/".
    if ! tar -xzf "$tmp" -C "$PY_HOME.new"; then
        rm -rf "$PY_HOME.new" "$tmp"
        fail "[!] Could not unpack Python." 2
    fi
    rm -f "$tmp"
    rm -rf "$PY_HOME"
    mv "$PY_HOME.new/python" "$PY_HOME" && rm -rf "$PY_HOME.new"
    # Keep this Python clean: pip refuses to install into it (PEP 668), so install.sh builds TubeCLI its own
    # virtualenv in ~/tubecli/.venv - the same path Homebrew's Python already takes.
    for d in "$PY_HOME"/lib/python3.*; do
        [ -d "$d" ] && printf '[externally-managed]\nError=This Python belongs to TubeCLI Connect. Install packages in a virtualenv.\n' > "$d/EXTERNALLY-MANAGED"
    done
    PY="$PY_HOME/bin/python3"
    py_ok "$PY" || fail "[!] The downloaded Python does not run on this Mac." 2
    say "[OK] Python $PBS_PY installed in $PY_HOME"
}

ensure_python() {
    if find_python; then
        say "[OK] Python $("$PY" -c 'import sys; print(".".join(map(str, sys.version_info[:3])))' 2>/dev/null) found ($PY)"
        return 0
    fi
    if [ "$OS_NAME" != "Darwin" ]; then
        # Linux: the connector runs on any python3 and the TubeCLI installer (install.sh / install-cn.sh) installs a
        # 3.10+ through the package manager - the old one-line command did exactly this.
        PY=$(command -v python3 2>/dev/null)
        [ -n "$PY" ] || fail "[!] python3 is missing. Install it (for example: sudo apt install python3), then run this command again." 2
        warn "[!] Python 3.10+ not found - using $PY to start; the TubeCLI installer adds a newer one."
        return 0
    fi
    if [ "$NO_INSTALL" = "1" ]; then
        fail "[!] Python 3.10+ is missing. Install it from https://www.python.org/downloads/macos/ and run this command again." 2
    fi
    install_python_mac
}

# ── 3. Connector ─────────────────────────────────────────────────────────────
main() {
    say "TubeCLI Connect - $OS_NAME $ARCH"
    ensure_clt
    ensure_python
    case "$PY" in
        "$PY_HOME"/*) export PATH="$PY_HOME/bin:$PATH" ;;
        *) export PATH="$(dirname "$PY"):$PATH" ;;
    esac
    [ -n "$GH_PROXY" ] && export TUBECLI_GH_PROXY="$GH_PROXY"
    local client="$CLIENT_PATH"
    if [ -z "$client" ]; then
        client="$HOME/tubecli_connect.py"
        if [ "$DRY_RUN" = "1" ]; then
            say "[dry-run] would download $(gh "${RAW}client/tubecli_connect.pyw") -> $client"
        else
            curl -fsSL --retry 3 -o "$client" "$(gh "${RAW}client/tubecli_connect.pyw")" \
                || fail "[!] Could not download the TubeCLI connector. Check the internet connection and run the command again." 4
        fi
    elif [ ! -f "$client" ]; then
        fail "[!] Connector not found: $client" 4
    fi
    set -- "$client"
    [ -n "$CODE" ] && set -- "$client" "--code=$CODE"
    if [ "$DRY_RUN" = "1" ]; then
        say "[dry-run] PATH starts with: ${PATH%%:*}"
        say "[dry-run] would run: $PY $*"
        return 0
    fi
    say "[*] Starting the TubeCLI connector..."
    exec "$PY" "$@"
}

main
