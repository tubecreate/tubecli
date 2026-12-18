"""
TubeCLI Extension System
Enhanced extension architecture with git-based install, external discovery,
SKILL.md for AI guidance, and extension-provided workflow nodes.
"""
import os
import sys
import json
import logging
import importlib
import importlib.util
import subprocess
import shutil
from typing import Dict, List, Optional, Any, Type

_REG_ETAG = "7a9914970986f0dc"  # registry cache tag
from pathlib import Path
from tubecli.config import DATA_DIR, EXTENSIONS_EXTERNAL_DIR

logger = logging.getLogger('ExtensionManager')


def _run_node_tool(tool: str, tool_args: List[str], *, cwd: str,
                   timeout: int, label: str) -> bool:
    """Run an npm/npx command portably, and say so when it fails.

    shell=False with an executable we resolve ourselves. Passing an arg LIST
    together with shell=True means two different things per platform: Windows
    joins it into one command string, but POSIX rewrites it to
    ['/bin/sh', '-c'] + args, so only the first element is the command and the
    rest are bound to $0, $1... and dropped. `npm install` was therefore a bare
    `npm` on Linux and macOS — it printed usage, exited, and installed nothing,
    which is why an extension could report a successful install and then fail at
    first use. shutil.which is what makes dropping shell=True safe on Windows:
    it resolves npm/npx to the npm.cmd/npx.cmd shims that shell=True used to find.

    The result used to be discarded entirely, so a real npm failure was silent
    too. Returns True only when the command actually ran and exited 0.
    """
    exe = shutil.which(tool)
    if not exe:
        logger.warning("%s: `%s` not found on PATH — skipped.", label, tool)
        return False
    try:
        result = subprocess.run([exe] + tool_args, cwd=cwd, capture_output=True,
                                text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        logger.warning("%s: `%s %s` timed out after %ss.",
                       label, tool, " ".join(tool_args), timeout)
        return False
    if result.returncode != 0:
        tail = (result.stderr or result.stdout or "").strip().splitlines()[-3:]
        logger.warning("%s: `%s %s` exited %s. %s", label, tool,
                       " ".join(tool_args), result.returncode, " / ".join(tail))
        return False
    return True


# ── Version comparison & Git Helpers ─────────────────────────────────

def compare_versions(v1: str, v2: str) -> int:
    """Compare two version strings. Support both standard YYYY.MM.DD.HHMMSS and semver.
    Returns:
        1 if v1 > v2
        -1 if v1 < v2
        0 if v1 == v2
    """
    def parse(v):
        parts = []
        for part in str(v).strip().split('.'):
            if part.isdigit():
                parts.append(int(part))
            else:
                parts.append(part)
        return parts

    p1 = parse(v1)
    p2 = parse(v2)
    
    for i in range(max(len(p1), len(p2))):
        el1 = p1[i] if i < len(p1) else 0
        el2 = p2[i] if i < len(p2) else 0
        
        if type(el1) != type(el2):
            el1 = str(el1)
            el2 = str(el2)
            
        if el1 > el2:
            return 1
        elif el1 < el2:
            return -1
    return 0


def _is_git_worktree(dir_path: str) -> bool:
    """dir_path có đúng là gốc một bản git dùng được không. So gốc với chính thư mục: .git hỏng thì git
    đi ngược lên thư mục cha (bản cài TubeCLI cũng là repo git) và báo «có» nhầm."""
    try:
        r = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=dir_path,
                           capture_output=True, text=True, timeout=15)
        if r.returncode != 0 or not r.stdout.strip():
            return False
        return os.path.normcase(os.path.realpath(r.stdout.strip())) == os.path.normcase(os.path.realpath(dir_path))
    except Exception:
        return False


def get_git_tracking_branch(dir_path: str) -> str:
    """Get remote upstream branch name (e.g. main, master)."""
    import subprocess
    try:
        res = subprocess.run(
            ["git", "rev-parse", "--abbrev-ref", "@{u}"],
            cwd=dir_path, capture_output=True, text=True, timeout=5
        )
        if res.returncode == 0 and res.stdout.strip():
            parts = res.stdout.strip().split('/', 1)
            if len(parts) == 2:
                return parts[1]
    except Exception:
        pass
    
    try:
        res = subprocess.run(
            ["git", "branch", "-r"],
            cwd=dir_path, capture_output=True, text=True, timeout=5
        )
        if res.returncode == 0:
            branches = res.stdout.strip()
            if "origin/main" in branches:
                return "main"
            elif "origin/master" in branches:
                return "master"
    except Exception:
        pass
    return "main"


def get_git_commit_version(dir_path: str, remote: bool = False, branch: str = "main") -> Optional[str]:
    """Get the git commit datetime formatted as standard YYYY.MM.DD.HHMMSS."""
    import subprocess
    try:
        if remote:
            cmd = ["git", "log", "-n", "1", "--format=%cd", "--date=format:%Y.%m.%d.%H%M%S", f"origin/{branch}"]
        else:
            cmd = ["git", "log", "-n", "1", "--format=%cd", "--date=format:%Y.%m.%d.%H%M%S"]
            
        res = subprocess.run(cmd, cwd=dir_path, capture_output=True, text=True, timeout=10)
        if res.returncode == 0:
            return res.stdout.strip()
    except Exception:
        pass
    return None


def get_git_remote_url(dir_path: str) -> Optional[str]:
    """Get remote origin URL for the git repository — for DISPLAY: never with a token or password in it."""
    import subprocess
    from tubecli.core.git_secrets import strip_credentials
    try:
        res = subprocess.run(
            ["git", "config", "--get", "remote.origin.url"],
            cwd=dir_path, capture_output=True, text=True, timeout=5
        )
        if res.returncode == 0:
            return strip_credentials(res.stdout)
    except Exception:
        pass
    return None


EXTENSIONS_CONFIG_FILE = os.path.join(DATA_DIR, "extensions.json")

# ── Extension Manifest Schema ────────────────────────────────────────

REQUIRED_MANIFEST_FIELDS = ["name", "version", "description", "entry", "extension_class"]

MANIFEST_TEMPLATE = {
    "name": "",
    "version": "1.0.0",
    "description": "",
    "author": "",
    "entry": "extension.py",
    "extension_class": "",
    "dependencies": [],
    "nodes": [],
    "skill_md": "SKILL.md",
    "ui_static": "",
    "api_prefix": "",
    "min_tubecli_version": "0.1.0",
}


def validate_manifest(manifest: dict) -> List[str]:
    """Validate a tubecli-extension.json manifest. Returns list of errors."""
    errors = []
    for field in REQUIRED_MANIFEST_FIELDS:
        if not manifest.get(field):
            errors.append(f"Missing required field: '{field}'")
    if manifest.get("name") and not manifest["name"].replace("_", "").replace("-", "").isalnum():
        errors.append(f"Invalid extension name: '{manifest['name']}' (use alphanumeric, -, _)")
    return errors


# ── Extension Base Class ─────────────────────────────────────────────

class Extension:
    """Base class for all TubeCLI extensions."""
    name: str = "base_extension"
    version: str = "0.1.0"
    description: str = ""
    author: str = ""
    default_port: Optional[int] = None
    extension_type: str = "system"       # "system" | "external"
    extension_dir: Optional[str] = None  # absolute path to extension directory

    def __init__(self):
        self.enabled = False
        self.current_port: Optional[int] = self.default_port
        self._routes = []
        self._commands = []
        self._manifest: dict = {}

    # ── Lifecycle Hooks ──────────────────────────────────────

    def on_install(self):
        """Called when extension is first installed."""
        pass

    def on_enable(self):
        """Called when extension is enabled."""
        pass

    def on_disable(self):
        """Called when extension is disabled."""
        pass

    def on_uninstall(self):
        """Called before extension is removed."""
        pass

    # ── Extension Points ─────────────────────────────────────

    def get_routes(self):
        """Return FastAPI router for API routes."""
        return None

    def get_commands(self):
        """Return Click command group for CLI commands."""
        return None

    def get_nodes(self) -> Dict[str, Any]:
        """Return dict of {node_type: NodeClass} this extension provides."""
        return {}

    def get_skills(self) -> List[Dict]:
        """Return list of skill definitions this extension provides.
        Each item should match the format used in default_skills.py:
        {
            "name": str,
            "description": str,
            "skill_type": str,
            "commands": List[str],
            "workflow_data": dict,
        }
        """
        return []

    def get_skill_md(self) -> Optional[str]:
        """Return SKILL.md content for AI guidance."""
        if self.extension_dir:
            skill_md_path = os.path.join(self.extension_dir, "SKILL.md")
            if os.path.exists(skill_md_path):
                try:
                    with open(skill_md_path, "r", encoding="utf-8") as f:
                        return f.read()
                except Exception:
                    pass
        return None

    def get_ui_static_dir(self) -> Optional[str]:
        """Return absolute path to extension's static UI directory."""
        if self.extension_dir:
            static_dir = os.path.join(self.extension_dir, "static")
            if os.path.isdir(static_dir):
                return static_dir
        return None

    def get_telegram_actions(self) -> Dict[str, Any]:
        """Return a dict of {action_name: async_handler_function} for Telegram Bot.
        Each handler receives (action_data: dict, context: dict) and returns str or dict.
        Override this in your extension to register Telegram-accessible actions.
        """
        return {}

    def get_group_kinds(self) -> List:
        """Return the EntityKind objects (tubecli.core.group_context) this
        extension contributes to Flow Builder groups — the materials a group
        can hold and describe to its agents (file_manager: files, folders;
        auth_manager: sheets). Registered when the extension is enabled and
        withdrawn when it is disabled: a disabled kind's entries stay on disk
        but are silent, and its actions are unreachable anyway.
        """
        return []

    def get_manifest(self) -> dict:
        """Return extension manifest data."""
        return self._manifest or {
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "author": self.author,
            "extension_type": self.extension_type,
        }

    # ── Serialization ────────────────────────────────────────

    def to_dict(self) -> dict:
        manifest = self._manifest or {}
        git_url = None
        if self.extension_dir:
            git_dir = os.path.join(self.extension_dir, ".git")
            if os.path.exists(git_dir):
                git_url = get_git_remote_url(self.extension_dir)
                git_ver = get_git_commit_version(self.extension_dir)
                manifest_ver = manifest.get("version", "")
                if git_ver:
                    # Re-read manifest version from disk (hot-reload support)
                    try:
                        import json as _json
                        mf = os.path.join(self.extension_dir, "tubecli-extension.json")
                        if os.path.exists(mf):
                            with open(mf, "r", encoding="utf-8-sig") as _f:
                                manifest_ver = _json.load(_f).get("version", manifest_ver)
                    except Exception:
                        pass
                    # Use whichever is newer: manifest version or git commit version
                    if manifest_ver and compare_versions(manifest_ver, git_ver) > 0:
                        self.version = manifest_ver
                    else:
                        self.version = git_ver
        return {
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "author": self.author,
            "enabled": self.enabled,
            "default_port": self.default_port,
            "current_port": self.current_port,
            "extension_type": self.extension_type,
            "extension_dir": self.extension_dir,
            "icon": manifest.get("icon", "📦"),
            "has_skill_md": self.get_skill_md() is not None,
            "has_nodes": bool(self.get_nodes()),
            "has_ui": self.get_ui_static_dir() is not None,
            "page_url": manifest.get("page_url", ""),
            "display_name": manifest.get("display_name", ""),
            "category": manifest.get("category", ""),
            "tags": manifest.get("tags", []),
            "license": manifest.get("license", ""),
            "homepage": manifest.get("homepage", ""),
            "donate": manifest.get("donate", ""),
            "git_url": git_url,
            # Why the extension's URLs 404 even though it is listed: set by
            # register_api_routes when get_routes() raised (typically an
            # ImportError for a missing Python dependency), and by
            # _ensure_extension_deps when pip itself failed.
            "route_error": getattr(self, "route_error", None),
            "deps_error": getattr(self, "deps_error", None),
            # So the dashboard can print the exact `pip install …` remedy.
            "dependencies": manifest.get("dependencies", []),
        }


# ── Extension Manager ────────────────────────────────────────────────

def _scrub_git(text) -> str:
    """Câu lỗi của git hay chép nguyên địa chỉ kèm token («could not read Password for 'https://ghp_…@github.com'»)."""
    from tubecli.core.git_secrets import scrub
    return scrub(text)


def _git_url_refusal(git_url) -> str:
    """Why this git URL may not be cloned, or "" when it may (security review 13/10/2026).

    Accepted: https:// URLs, scp-style SSH (git@host:owner/repo.git) and an existing
    local directory (developers install their own checkout). Refused: anything that
    starts with "-" (git would read it as an option, e.g. --upload-pack=<command>),
    other transports (ext::, file://, fd::, plain http://), embedded credentials,
    and control characters.
    """
    import re as _re

    url = str(git_url or "").strip()
    if not url:
        return "git_url is empty."
    if url.startswith("-"):
        return "git_url may not start with '-'."
    if any(ord(ch) < 32 for ch in url):
        return "git_url contains control characters."
    if os.path.isdir(url):
        return ""
    if _re.match(r"^https://[^\s/@]+(/[^\s]*)?$", url):
        return ""
    if _re.match(r"^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$", url):
        return ""
    return ("Only https:// or git@host:owner/repo URLs (or a local folder) can be "
            "installed.")


# ── Commit pinning + install provenance (security review 13/10/2026, point 5) ──
#
# An extension runs IN-PROCESS with TubeCLI's rights — there is no sandbox (SECURITY.md,
# "Installing extensions"). What the owner can control is WHICH code runs: a pin makes
# the install check out exactly the commit that was reviewed and refuses otherwise, and
# the provenance record says afterwards what was installed, from where, at which commit,
# with which dependency manifests. A pin must be a FULL hash: a branch or tag can be
# moved, and a short hash can be forged by whoever controls the repository (they can
# mint a second commit with the same 7-character prefix).

def _split_pin(git_url, commit=None) -> tuple:
    """(url, pin, error) — the pin comes from `commit` or a `#<full hash>` URL suffix.

    The suffix lets every caller that only passes a URL (Market, essentials, CLI)
    pin too. "" pin = not pinned (install the default branch, as before).
    """
    import re as _re

    url = str(git_url or "").strip()
    pin = str(commit or "").strip().lower()
    if "#" in url and not os.path.isdir(url):
        url, frag = url.rsplit("#", 1)
        frag = frag.strip().lower()
        if pin and frag and frag != pin:
            return url, "", "The URL #commit and the commit field disagree."
        pin = pin or frag
    if pin and not _re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", pin):
        return url, "", ("A pin must be the full commit hash (40 hex characters) — branches, "
                         "tags and short hashes can be moved or forged.")
    return url, pin, ""


def _git_head(repo_dir) -> str:
    """The commit a checkout is at, or "" when it cannot be read."""
    try:
        r = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo_dir,
                           capture_output=True, text=True, timeout=15)
        return r.stdout.strip().lower() if r.returncode == 0 else ""
    except Exception:
        return ""


def _checkout_pin(repo_dir, pin: str) -> str:
    """Move a fresh clone to `pin` and PROVE it got there; "" on success, else why not.

    The clone is shallow, so first ask the remote for exactly that commit (GitHub and
    most hosts allow fetching a full hash); a host that refuses gets the full history
    instead. The final HEAD check is what makes the pin binding — a tag or branch that
    happens to be named like the hash cannot redirect it.
    """
    def git(*args, timeout=120):
        return subprocess.run(["git", *args], cwd=repo_dir, capture_output=True,
                              text=True, timeout=timeout)

    try:
        if _git_head(repo_dir) != pin:
            git("fetch", "--depth", "1", "origin", pin)
            if git("cat-file", "-e", pin + "^{commit}").returncode != 0:
                git("fetch", "--unshallow", "origin", timeout=300)
            r = git("-c", "advice.detachedHead=false", "checkout", "--detach", pin)
            if r.returncode != 0:
                return (f"Commit {pin} is not in that repository: "
                        f"{(r.stderr or '').strip()[:200]}")
    except FileNotFoundError:
        return "Git is not installed or not in PATH."
    except subprocess.TimeoutExpired:
        return f"Timed out fetching commit {pin}."
    head = _git_head(repo_dir)
    if head != pin:
        return f"Pinned to {pin} but the checkout is at {head or 'an unknown commit'}; refused."
    return ""


def _remove_tree(path) -> None:
    """Delete a refused clone completely. git marks its object files read-only, so on
    Windows a plain rmtree(ignore_errors=True) silently leaves the folder behind — and
    a leftover folder blocks the next install ("already exists") or is picked up by
    discovery at the next start, loading code the install had refused."""
    import stat as _stat

    def _retry(func, p, *_):
        try:
            os.chmod(p, _stat.S_IWRITE)
            func(p)
        except Exception:
            pass

    try:
        if sys.version_info >= (3, 12):
            shutil.rmtree(path, onexc=_retry)
        else:
            shutil.rmtree(path, onerror=_retry)
    except Exception:
        pass


# Files that decide what gets installed besides the extension's own code.
_DEPENDENCY_FILES = ("requirements.txt", "package.json", "package-lock.json")


def _provenance_file() -> Path:
    import tubecli.config as _cfg  # read at call time (tests point DATA_DIR elsewhere)

    return Path(_cfg.DATA_DIR) / "extension_provenance.json"


def read_provenance(name: Optional[str] = None):
    """All install records ({name: record}), or one record / None."""
    try:
        data = json.loads(_provenance_file().read_text(encoding="utf-8"))
    except Exception:
        data = {}
    if not isinstance(data, dict):
        data = {}
    return data.get(name) if name is not None else data


def _provenance_entry(source: str, repo_dir: str, pin: str = "", previous: Optional[dict] = None) -> dict:
    """What is installed: source URL, commit, pin, and a sha256 of each dependency file."""
    import hashlib
    import time
    from tubecli.core.git_secrets import strip_credentials

    deps = {}
    for fn in _DEPENDENCY_FILES:
        p = os.path.join(repo_dir, fn)
        if os.path.isfile(p):
            try:
                with open(p, "rb") as f:
                    deps[fn] = hashlib.sha256(f.read()).hexdigest()
            except OSError:
                pass
    entry = {
        "source": strip_credentials(source),
        "commit": _git_head(repo_dir),
        "pinned": bool(pin),
        "recorded_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "dependency_files": deps,
    }
    if previous and previous.get("commit") and previous.get("commit") != entry["commit"]:
        entry["previous_commit"] = previous["commit"]
    return entry


def _record_provenance(name: str, entry: Optional[dict]) -> None:
    """Store (or, with None, forget) one extension's record. Never raises: a record
    that cannot be written must not undo an install that already happened."""
    try:
        from tubecli.core.private_file import write_json_private

        data = read_provenance()
        if entry is None:
            data.pop(name, None)
        else:
            data[name] = entry
        write_json_private(_provenance_file(), data)
    except Exception as e:
        logger.warning(f"Could not write extension provenance for '{name}': {e}")


class ExtensionManager:
    """Discovers, loads, and manages extensions (built-in + external)."""

    # Built-in system extensions to discover
    BUILTIN_EXTENSIONS = [
        "tubecli.extensions.webui",
        "tubecli.extensions.market",
        "tubecli.extensions.cloud_api",
        "tubecli.extensions.ollama_manager",
        "tubecli.extensions.multi_agents",
        "tubecli.extensions.browser",
        "tubecli.extensions.browser_scripts",
        "tubecli.extensions.website_manager",
        "tubecli.extensions.studio3d",
        "tubecli.extensions.douyin_downloader",
        "tubecli.extensions.auth_manager",
        "tubecli.extensions.keychain",
        "tubecli.extensions.media_library",
        "tubecli.extensions.calendar_manager",
        "tubecli.extensions.file_manager",
        "tubecli.extensions.universal_tracker",
        "tubecli.extensions.codex",
        "tubecli.extensions.chat",
        "tubecli.extensions.video_studio",
        # Sibling of video_studio: the content-video pipeline (corpus → Content
        # Studio → mp4) hosted on codex. Talks to the Studio over HTTP only.
        "tubecli.extensions.content_video",
        # ADN nội dung (16/10/2026): cấu trúc + văn phong học từ bài mẫu; content_video chèn vào prompt người viết.
        "tubecli.extensions.content_dna",
        # Bundled so the workflow builder's Video node group exists on every
        # install. The AI prompt instructs the model to use video_processing for
        # any video task; when this was a Marketplace-only extension, a server
        # installed by git clone had no such node and the builder silently turned
        # the model's answer into an empty python_code box.
        "tubecli.extensions.video_editor",
        # Paired with video_editor: video_download.file_path feeds
        # video_processing.input_file, so "fetch a clip then trim it" — the
        # commonest video request — works without a Marketplace step.
        "tubecli.extensions.video_downloader",
        # Bộ dựng canvas (node-canvas + ffmpeg) của dây chuyền «Diễn giải» — nằm trong
        # lõi từ 22/9/2026 để cập nhật cùng hệ thống; trước là gói riêng trên Chợ nên máy
        # cài Content Studio xong vẫn thiếu bộ dựng. Gói Chợ canvas_eng còn cho lõi cũ.
        "tubecli.extensions.canvas_engine",
        # NOTE: capcut_tts is now an EXTERNAL extension (its own repo,
        # tubecli-ext-capcut-tts) installed via "Install from Git", not a
        # built-in. It is deliberately not listed here.
    ]

    # Essential external extensions to auto-install if missing
    ESSENTIAL_EXTENSIONS = [
        # browser is now a built-in extension
    ]

    def __init__(self):
        self._extensions: Dict[str, Extension] = {}
        self._config: Dict[str, Any] = {}
        # App FastAPI đang chạy + tên các extension ĐÃ gắn route, để bật extension
        # lúc đang chạy cũng gắn được route ngay (xem _mount_routes).
        self._app = None
        self._routed: set = set()
        # Route mà MỖI extension đã gắn vào app — nạp lại nóng phải gỡ đúng chúng.
        self._route_objs: Dict[str, list] = {}
        self._load_config()

    def _load_config(self):
        try:
            if os.path.exists(EXTENSIONS_CONFIG_FILE):
                with open(EXTENSIONS_CONFIG_FILE, "r", encoding="utf-8") as f:
                    self._config = json.load(f)
        except Exception:
            self._config = {}

    def _save_config(self):
        os.makedirs(os.path.dirname(EXTENSIONS_CONFIG_FILE), exist_ok=True)
        with open(EXTENSIONS_CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(self._config, f, indent=2, ensure_ascii=False)

    # ── Discovery ────────────────────────────────────────────

    def discover_extensions(self):
        """Auto-discover all extensions: built-in system + external."""
        # 0. Ensure essential extensions are installed
        self.ensure_essential_extensions()

        # 1. Built-in system extensions
        for module_path in self.BUILTIN_EXTENSIONS:
            try:
                mod = importlib.import_module(module_path)
                if hasattr(mod, "extension_instance"):
                    extension = mod.extension_instance
                    extension.extension_type = "system"
                    if not extension.extension_dir:
                        extension.extension_dir = os.path.dirname(
                            getattr(mod, "__file__", "")
                        )
                    self.register(extension)
                    # Auto-enable newly discovered built-in extensions
                    if extension.name not in self._config:
                        logger.info(f"Auto-enabling new built-in extension: {extension.name}")
                        self.enable(extension.name)
            except ImportError as e:
                logger.debug(f"Extension {module_path} not available: {e}")
            except Exception as e:
                logger.error(f"Error loading extension {module_path}: {e}")

        # 2. External extensions (git-installed)
        self.discover_external_extensions()

    def ensure_essential_extensions(self):
        """Auto-install essential extensions from git if missing."""
        ext_dir = str(EXTENSIONS_EXTERNAL_DIR)
        for essential in self.ESSENTIAL_EXTENSIONS:
            # Check if directory exists (by repo name or manifest name)
            # Standard repo name for browser-control is browser-control or browser-laucher
            # We check the manifest name matches to be sure.
            
            is_installed = False
            if os.path.exists(ext_dir):
                for entry in os.listdir(ext_dir):
                    target_dir = os.path.join(ext_dir, entry)
                    manifest_file = os.path.join(target_dir, "tubecli-extension.json")
                    if os.path.exists(manifest_file):
                        try:
                            with open(manifest_file, "r", encoding="utf-8-sig") as f:
                                manifest = json.load(f)
                                if manifest.get("name") == essential["name"]:
                                    is_installed = True
                                    break
                        except Exception:
                            continue
            
            if not is_installed:
                logger.info(f"Auto-installing essential extension: {essential['name']}...")
                print(f"📦 First run: Auto-installing {essential['name']} extension...")
                res = self.install_from_git(essential["git_url"])
                if res["status"] == "success":
                    logger.info(f"Successfully auto-installed {essential['name']}")
                else:
                    logger.error(f"Failed to auto-install {essential['name']}: {res['message']}")

    def discover_external_extensions(self):
        """Scan data/extensions_external/ for installed external extensions."""
        ext_dir = str(EXTENSIONS_EXTERNAL_DIR)
        if not os.path.isdir(ext_dir):
            return

        for entry in os.listdir(ext_dir):
            extension_path = os.path.join(ext_dir, entry)
            if not os.path.isdir(extension_path):
                continue

            manifest_file = os.path.join(extension_path, "tubecli-extension.json")
            if not os.path.exists(manifest_file):
                logger.debug(f"Skipping {entry}: no tubecli-extension.json")
                continue

            try:
                with open(manifest_file, "r", encoding="utf-8-sig") as f:
                    manifest = json.load(f)

                errors = validate_manifest(manifest)
                if errors:
                    logger.error(f"Invalid manifest in {entry}: {errors}")
                    continue

                # Already loaded?
                if manifest["name"] in self._extensions:
                    continue

                # Load extension module dynamically
                extension = self._load_external_extension(extension_path, manifest)
                if extension:
                    self.register(extension)
                    # Auto-enable newly discovered external extensions
                    # (only if not already in config — respects user's manual disable)
                    if extension.name not in self._config:
                        logger.info(f"Auto-enabling new external extension: {extension.name}")
                        self.enable(extension.name)

            except Exception as e:
                logger.error(f"Error loading external extension {entry}: {e}")

    def _load_external_extension(self, extension_path: str, manifest: dict) -> Optional[Extension]:
        """Dynamically load an external extension from its directory."""
        entry_file = os.path.join(extension_path, manifest["entry"])
        if not os.path.exists(entry_file):
            logger.error(f"Entry file not found: {entry_file}")
            return None

        extension_name = manifest["name"]
        module_name = f"tubecli_ext_{extension_name}"

        try:
            # Add extension path to sys.path temporarily
            if extension_path not in sys.path:
                sys.path.insert(0, extension_path)

            spec = importlib.util.spec_from_file_location(module_name, entry_file)
            if not spec or not spec.loader:
                logger.error(f"Cannot create module spec for {entry_file}")
                return None

            mod = importlib.util.module_from_spec(spec)
            sys.modules[module_name] = mod
            spec.loader.exec_module(mod)

            # Get the extension class
            cls_name = manifest["extension_class"]
            if not hasattr(mod, cls_name):
                logger.error(f"Extension class '{cls_name}' not found in {entry_file}")
                return None

            extension_cls = getattr(mod, cls_name)
            extension = extension_cls()
            extension.extension_type = "external"
            extension.extension_dir = extension_path
            extension._manifest = manifest
            extension.name = manifest["name"]
            
            # Determine version: prefer manifest version if newer than git commit date
            ext_ver = manifest.get("version", "0.1.0")
            git_dir = os.path.join(extension_path, ".git")
            if os.path.exists(git_dir):
                git_ver = get_git_commit_version(extension_path)
                if git_ver:
                    # Manifest version wins if explicitly set newer than git commit date
                    if ext_ver and compare_versions(ext_ver, git_ver) > 0:
                        pass  # keep ext_ver (manifest wins)
                    else:
                        ext_ver = git_ver
            
            extension.version = ext_ver
            extension.description = manifest.get("description", "")
            extension.author = manifest.get("author", "")

            return extension

        except Exception as e:
            logger.error(f"Error loading external extension {extension_name}: {e}")
            return None

    # ── Registration ─────────────────────────────────────────

    def _default_on(self, extension: Extension) -> bool:
        """Extension CÀI SẴN mà người dùng CHƯA có ý kiến ⇒ bật.

        Chỉ `tubecli init` bật extension hệ thống, còn register() coi "không có
        trong extensions.json" là tắt. Nghĩa là mọi extension cài sẵn RA SAU ngày
        người dùng init đều nằm im: nó vẫn hiện trong sidebar (đối tượng đã nạp)
        nhưng register_api_routes() bỏ qua vì chưa bật, nên MỌI URL của nó trả 404
        — Kho nguyên liệu là ca vừa gặp: kéo file vào canvas báo "Not Found" vì
        /api/v1/media/* không tồn tại. Người dùng không có cách nào đoán ra rằng
        phải chạy lại init.

        Chỉ tính khi THIẾU HẲN khoá "enabled": ai tự tay tắt thì vẫn tắt.
        """
        if extension.extension_type != "system":
            return False
        return "enabled" not in self._config.get(extension.name, {})

    def register(self, extension: Extension):
        """Register a extension instance."""
        self._extensions[extension.name] = extension

        # Restore config (port, enabled)
        cfg = self._config.get(extension.name, {})
        if "port" in cfg:
            extension.current_port = cfg["port"]

        want = bool(cfg.get("enabled", False))
        if not want and self._default_on(extension):
            want = True
            self._config.setdefault(extension.name, {})["enabled"] = True
            try:
                self._save_config()
            except Exception as e:      # noqa: BLE001
                # Ghi được hay không thì lượt chạy này vẫn phải bật, đừng vì lỗi ghi
                # file mà để extension cài sẵn tiếp tục 404.
                logger.warning(f"Could not persist default-on for {extension.name}: {e}")
        if want:
            extension.enabled = True
            try:
                extension.on_enable()
            except Exception as e:
                logger.error(f"Error enabling extension {extension.name}: {e}")
        self._sync_group_kinds(extension, want)

    # ── Enable / Disable ─────────────────────────────────────

    def enable(self, name: str) -> bool:
        extension = self._extensions.get(name)
        if not extension:
            return False
        # register() already calls on_enable() for anything the saved config marks
        # enabled, and `tubecli init` then calls enable() for every system
        # extension — so every on_enable() ran twice on a normal startup, doing its
        # setup twice and printing its errors twice.
        already_enabled = extension.enabled
        extension.enabled = True
        if not already_enabled:
            extension.on_enable()
        self._sync_group_kinds(extension, True)
        self._config.setdefault(name, {})["enabled"] = True
        self._save_config()
        # Gắn route NGAY, đừng để người dùng bật xong rồi gặp 404 tới lần restart.
        self._mount_routes(extension)
        return True

    def disable(self, name: str) -> bool:
        extension = self._extensions.get(name)
        if not extension:
            return False
        extension.enabled = False
        # Withdrawn before on_disable so a hook that raises cannot leave the
        # kinds registered for an extension that already reads as disabled.
        self._sync_group_kinds(extension, False)
        extension.on_disable()
        self._config.setdefault(name, {})["enabled"] = False
        self._save_config()
        return True

    # ── Group kinds (tubecli.core.group_context) ─────────────

    def _sync_group_kinds(self, extension: Extension, enabled: bool):
        """Register the entity kinds an extension contributes to Flow groups
        while it is enabled, withdraw them when it is not. Same tolerance as
        get_all_telegram_actions: one extension's failure is logged and costs
        only its own kinds — never another extension's, and never the
        enable/disable itself."""
        try:
            ext_kinds = extension.get_group_kinds() or []
        except Exception as e:
            logger.error(f"Error collecting group kinds for {extension.name}: {e}")
            return
        if not ext_kinds:
            return
        try:
            from tubecli.core import group_context
        except Exception as e:
            logger.error(f"group_context unavailable, kinds of {extension.name} not registered: {e}")
            return
        for k in ext_kinds:
            try:
                if enabled:
                    group_context.register_kind(k)
                else:
                    group_context.unregister_kind(getattr(k, "key", ""))
            except Exception as e:
                logger.error(f"Error registering group kind {getattr(k, 'key', k)!r} "
                             f"for {extension.name}: {e}")

    # ── Getters ──────────────────────────────────────────────

    def get(self, name: str) -> Optional[Extension]:
        return self._extensions.get(name)

    def get_all(self) -> List[Extension]:
        return list(self._extensions.values())

    def get_enabled(self) -> List[Extension]:
        return [p for p in self._extensions.values() if p.enabled]

    def set_port(self, name: str, port: int) -> bool:
        extension = self._extensions.get(name)
        if not extension:
            return False
        extension.current_port = port
        self._config.setdefault(name, {})["port"] = port
        self._save_config()
        return True

    # ── CLI / API Registration ───────────────────────────────

    def register_cli_commands(self, cli_group):
        """Register all enabled extension CLI commands to the main CLI group."""
        for extension in self.get_enabled():
            try:
                cmds = extension.get_commands()
                if cmds:
                    cli_group.add_command(cmds)
            except Exception as e:
                logger.error(f"Error registering CLI for {extension.name}: {e}")

    def _ensure_extension_deps(self, extension):
        """Auto-install missing Python dependencies declared in tubecli-extension.json."""
        manifest = getattr(extension, '_manifest', None)
        if not manifest:
            return
        deps = manifest.get("dependencies", [])
        if not deps:
            return

        missing = []
        for pkg in deps:
            # Normalize package name for import check: lunar-python → lunar_python
            import_name = pkg.replace("-", "_").split(">=")[0].split("<=")[0].split("==")[0].strip()
            try:
                importlib.import_module(import_name)
            except ImportError:
                missing.append(pkg)

        extension.deps_error = None
        if missing:
            print(f"[ExtensionManager] Installing dependencies for '{extension.name}': {', '.join(missing)}")
            try:
                # 120 s was too short for a package that has to compile on the
                # host (cryptography without a matching wheel); and the return
                # code was never checked, so a failed pip still printed
                # "installed successfully" and the import error that followed
                # looked unrelated. Check it, keep pip's last lines as the reason.
                r = subprocess.run(
                    [sys.executable, "-m", "pip", "install", *missing, "--quiet"],
                    capture_output=True, text=True, timeout=300,
                )
                if r.returncode == 0:
                    print(f"[ExtensionManager] Dependencies installed successfully for '{extension.name}'")
                else:
                    tail = (r.stderr or r.stdout or "").strip().splitlines()[-3:]
                    extension.deps_error = f"pip install {' '.join(missing)} failed: " + " | ".join(tail)
                    print(f"[ExtensionManager] WARNING: {extension.deps_error}", file=sys.stderr)
            except subprocess.TimeoutExpired:
                extension.deps_error = f"pip install {' '.join(missing)} timed out (300 s) — cài tay rồi restart."
                print(f"[ExtensionManager] WARNING: {extension.deps_error}", file=sys.stderr)
            except Exception as e:
                extension.deps_error = f"pip install {' '.join(missing)} error: {e}"
                print(f"[ExtensionManager] WARNING: Failed to install deps for '{extension.name}': {e}", file=sys.stderr)

    def register_api_routes(self, app):
        """Register all enabled extension API routes to the FastAPI app."""
        # Giữ app lại: bật extension lúc server ĐANG CHẠY cũng phải gắn được route
        # thay vì đợi restart (xem _mount_routes).
        self._app = app
        for extension in self.get_enabled():
            self._mount_routes(extension, app)

    def routes_live(self, name: str) -> bool:
        """Route của extension này đã nằm trong app đang chạy chưa."""
        return name in self._routed

    def _owned_routes(self, extension: Extension, app) -> list:
        """Route thuộc extension: cái đã ghi lúc gắn, cộng cái có endpoint nằm trong
        thư mục extension (route gắn nóng bằng đường khác, ví dụ Chợ cài mới).

        PHẢI gọi trước khi xoá module khỏi sys.modules — sau đó không tra ngược
        endpoint về file được nữa.
        """
        table = getattr(getattr(app, "router", None), "routes", None)
        if table is None:
            return []
        owned = list(self._route_objs.get(extension.name) or [])
        ids = {id(r) for r in owned}
        ext_dir = os.path.abspath(extension.extension_dir) if extension.extension_dir else ""
        if ext_dir:
            prefix = ext_dir + os.sep
            for r in table:
                if id(r) in ids:
                    continue
                ep = getattr(r, "endpoint", None)
                # File mã của CHÍNH hàm endpoint trước: vẫn đúng sau khi module của nó
                # đã bị xoá khỏi sys.modules (một lượt nạp nóng hỏng trước đó). Tra
                # theo sys.modules thì lúc ấy ra None và route cũ nằm lại chặn đường.
                f = getattr(getattr(ep, "__code__", None), "co_filename", None)
                if not f:
                    mod = sys.modules.get(getattr(ep, "__module__", "") or "")
                    f = getattr(mod, "__file__", None)
                try:
                    if f and os.path.abspath(f).startswith(prefix):
                        owned.append(r)
                        ids.add(id(r))
                except Exception:           # noqa: BLE001
                    continue
        return owned

    def hot_reload(self, name: str, app=None) -> dict:
        """Nạp lại mã MỘT extension ngay trong tiến trình đang chạy.

        Trước đây cập nhật một extension là khởi động lại CẢ TubeCLI: mọi phiên
        đăng nhập, lượt chạy, trình duyệt đang mở đều rớt vì một extension. Hai thứ
        bắt buộc restart đều gỡ được tại chỗ:
          1. route bản cũ nằm TRƯỚC trong bảng định tuyến và luôn thắng route mới
             → gắn route mới rồi gỡ route cũ trong MỘT lần gán (không có khoảng 404);
          2. module con của extension nằm trong sys.modules nên nạp lại vẫn ra mã cũ
             → xoá mọi module có file nằm trong thư mục extension.

        Không đổi cờ bật/tắt đã lưu. Hỏng ở bất kỳ bước nào thì route CŨ vẫn chạy
        như trước và trả reloaded=False kèm lý do — bên gọi tự lùi về khởi động lại.
        Extension tự khai `"hot_reload": false` trong manifest thì không nạp nóng.
        """
        app = app if app is not None else self._app
        old = self._extensions.get(name)
        if old is None:
            return {"reloaded": False, "reason": f"Extension '{name}' not found."}
        if old.extension_type != "external":
            return {"reloaded": False,
                    "reason": "built-in extensions ship with the TubeCLI core — update TubeCLI instead"}
        table = getattr(getattr(app, "router", None), "routes", None) if app is not None else None
        if table is None:
            return {"reloaded": False, "reason": "no running API server to reload into"}
        ext_dir = os.path.abspath(old.extension_dir or "")
        try:
            with open(os.path.join(ext_dir, "tubecli-extension.json"), "r", encoding="utf-8-sig") as f:
                manifest = json.load(f)
        except Exception as e:              # noqa: BLE001
            return {"reloaded": False, "reason": f"manifest unreadable: {e}"}
        if manifest.get("hot_reload") is False:
            return {"reloaded": False, "reason": "this extension asks for a full restart on update"}

        old_version = old.version
        was_enabled = old.enabled
        old_owned = self._owned_routes(old, app)
        old_ids = {id(r) for r in old_owned}
        try:
            old_nodes = dict(old.get_nodes() or {}) if was_enabled else {}
        except Exception:                   # noqa: BLE001
            old_nodes = {}

        # 1. Dừng bản cũ: tiến trình/luồng nền (CapCut dừng sidecar Node ở đây).
        if was_enabled:
            try:
                old.on_disable()
            except Exception as e:          # noqa: BLE001
                logger.warning(f"hot_reload {name}: on_disable of the old build failed: {e}")
            self._sync_group_kinds(old, False)

        # 2. Quên mã cũ: mọi module có file nằm trong thư mục extension.
        prefix = ext_dir + os.sep
        purged = 0
        for mod_name, mod in list(sys.modules.items()):
            f = getattr(mod, "__file__", None)
            try:
                if f and os.path.abspath(f).startswith(prefix):
                    del sys.modules[mod_name]
                    purged += 1
            except Exception:               # noqa: BLE001
                continue
        sys.modules.pop(f"tubecli_ext_{manifest.get('name', name)}", None)
        # Bytecode cũ: Python tin .pyc khi mtime (tính theo GIÂY) và kích thước file
        # .py khớp. Bản cập nhật ghi đè file trong cùng giây với cùng độ dài (chỉ đổi
        # "old" thành "new") là nạp lại vẫn ra MÃ CŨ — test bắt được đúng ca này.
        for root, dirs, _files in os.walk(ext_dir):
            for skip in ("node_modules", ".git"):
                if skip in dirs:
                    dirs.remove(skip)
            if "__pycache__" in dirs:
                shutil.rmtree(os.path.join(root, "__pycache__"), ignore_errors=True)
                dirs.remove("__pycache__")
        importlib.invalidate_caches()

        def _keep_old(reason: str) -> dict:
            # Route cũ còn nguyên và endpoint cũ vẫn giữ module cũ trong bộ nhớ, nên
            # máy chạy tiếp bản cũ; chỉ cần bật lại phần nền vừa dừng.
            if was_enabled:
                try:
                    old.on_enable()
                except Exception:           # noqa: BLE001
                    pass
                self._sync_group_kinds(old, True)
            self._extensions[name] = old
            # Trả lại danh sách route bản cũ: lượt nạp SAU phải biết mà gỡ chúng.
            self._route_objs[name] = list(old_owned)
            if was_enabled:
                self._routed.add(name)
            logger.warning(f"hot_reload {name} failed, old build kept: {reason}")
            return {"reloaded": False, "reason": reason, "old_version": old_version}

        # 3. Nạp bản mới.
        try:
            new = self._load_external_extension(ext_dir, manifest)
        except Exception as e:              # noqa: BLE001
            new = None
            load_error = f"{type(e).__name__}: {e}"
        else:
            load_error = "the extension module could not be loaded (see server log)"
        if new is None:
            return _keep_old(load_error)

        cfg = self._config.get(new.name, {})
        if "port" in cfg:
            new.current_port = cfg["port"]
        new.enabled = was_enabled
        self._extensions[new.name] = new
        setup_error = None
        if was_enabled:
            try:
                new.on_enable()
            except Exception as e:          # noqa: BLE001
                setup_error = f"{type(e).__name__}: {e}"
            self._sync_group_kinds(new, True)

        # 4. Gắn route mới TRƯỚC, gỡ route cũ SAU trong một lần gán: giữa hai bước
        #    route cũ vẫn thắng nên không request nào rơi vào 404.
        new_count = 0
        if was_enabled:
            self._routed.discard(new.name)
            self._route_objs.pop(new.name, None)
            if not self._mount_routes(new, app):
                # Mã mới gắn route không được: gỡ phần đã lỡ gắn, giữ bản cũ.
                stray = {id(r) for r in self._route_objs.pop(new.name, [])}
                if stray:
                    table[:] = [r for r in table if id(r) not in stray]
                try:
                    new.on_disable()
                except Exception:           # noqa: BLE001
                    pass
                return _keep_old(f"new routes failed: {new.route_error}")
            new_count = len(self._route_objs.get(new.name, []))
        table[:] = [r for r in table if id(r) not in old_ids]
        try:
            app.openapi_schema = None
        except Exception:                   # noqa: BLE001
            pass

        # 5. Node workflow: gỡ class cũ, nạp class mới (cùng luật kiểm tra lúc khởi động).
        #    Chỉ khi registry ĐÃ được nạp: import nó ở đây kéo theo toàn bộ module node
        #    và bộ quản lý extension toàn cục — trong một tiến trình chưa từng dùng node
        #    (CLI, test) việc đó bật hàng loạt extension thật cùng tác dụng phụ của
        #    chúng. Chưa nạp thì registry tự lấy class mới lúc cần lần đầu.
        reg = sys.modules.get("tubecli.nodes.registry")
        if reg is not None:
            try:
                node_registry = reg.NODE_REGISTRY
                for key, cls in old_nodes.items():
                    if node_registry.get(key) is cls:
                        node_registry.pop(key, None)
                if was_enabled:
                    self.register_extension_nodes(node_registry)
            except Exception as e:          # noqa: BLE001
                logger.warning(f"hot_reload {name}: workflow nodes not refreshed: {e}")

        logger.info(f"Hot-reloaded extension '{name}' {old_version} -> {new.version} "
                    f"(routes -{len(old_ids)} +{new_count}, modules purged {purged})")
        return {"reloaded": True, "extension": new.name, "old_version": old_version,
                "version": new.version, "routes_removed": len(old_ids), "routes_added": new_count,
                "modules_purged": purged, "setup_error": setup_error}

    def _mount_routes(self, extension: Extension, app=None) -> bool:
        """Gắn router của MỘT extension vào FastAPI. Trả về gắn được hay không.

        Route trước đây chỉ được gắn một lần lúc khởi động, nên bật extension từ
        bảng điều khiển xong nó hiện "đang bật" mà mọi URL vẫn 404 cho tới lần
        restart — trạng thái giao diện nói dối. Gắn ngay tại đây; `_routed` chặn
        gắn hai lần khi bật/tắt/bật lại.
        """
        app = app if app is not None else self._app
        if app is None or extension.name in self._routed:
            return extension.name in self._routed
        try:
            # Ensure extension dir is in sys.path so local imports work
            # (e.g. `from routes import router` inside extension.py)
            ext_dir = getattr(extension, 'extension_dir', None)
            if ext_dir and ext_dir not in sys.path:
                sys.path.insert(0, ext_dir)

            # Auto-install missing dependencies from manifest before loading
            self._ensure_extension_deps(extension)

            router = extension.get_routes()
            # Reached here → get_routes imported fine. Clear any earlier
            # failure so a fixed dependency stops showing as broken.
            extension.route_error = None
            if router:
                # Support extensions returning a list of routers
                routers = router if isinstance(router, list) else [router]
                table = getattr(getattr(app, "router", None), "routes", None)
                before = {id(x) for x in table} if table is not None else set()
                for r in routers:
                    app.include_router(r)
                if table is not None:
                    # Nhớ ĐÚNG route của extension này để hot_reload gỡ ra được.
                    self._route_objs[extension.name] = [x for x in table if id(x) not in before]
                logger.info(f"Registered API routes for extension '{extension.name}'")
                # Duplicated the logger line above, and no flag reached it — so
                # `api start --quiet` still printed 17 lines of routine startup
                # chatter. Backgrounded with `&`, that reads as the server having
                # hung rather than having started.
                if not os.environ.get("TUBECLI_QUIET"):
                    print(f"SUCCESS registering {extension.name} routes ({len(routers)} router(s))")
                # Gắn lúc đang chạy thì bảng openapi đã dựng sẵn phải bỏ đi,
                # kẻo /docs vẫn thiếu route vừa thêm.
                try:
                    app.openapi_schema = None
                except Exception:      # noqa: BLE001
                    pass
            self._routed.add(extension.name)
            return True
        except Exception as e:
            import traceback
            # Remember WHY, on the extension itself. Until now this failure
            # was swallowed here: the extension still appeared in the sidebar
            # (its object had loaded) while every one of its URLs 404'd, and
            # the only trace was a line in a server log the user never sees.
            # to_dict exposes route_error, and the dashboard shows it in
            # place of the dead iframe.
            deps_note = getattr(extension, "deps_error", None)
            extension.route_error = f"{type(e).__name__}: {e}" + (f" (pip: {deps_note})" if deps_note else "")
            # Failures are always shown: quiet is about routine noise, not about
            # hiding something that went wrong.
            logger.error(f"Failed to register API routes for extension '{extension.name}': {e}")
            print(f"FAILED to register API routes for extension '{extension.name}': {e}",
                  file=sys.stderr)
            traceback.print_exc()
            return False

    # ── Extension Nodes Registration ────────────────────────────

    def register_extension_nodes(self, node_registry: dict):
        """Merge all enabled extensions' nodes into the global NODE_REGISTRY.

        Values are validated before they go in. One extension returns a dict
        (a manifest-style description) instead of a class, and an unvalidated
        merge put that dict straight into the registry — where the very next
        `cls not in seen` in list_available_nodes() raised
        "TypeError: unhashable type: 'dict'" and took the whole node palette
        down with it. One malformed extension must not be able to do that.
        """
        try:
            from tubecli.nodes.base_node import BaseNode
        except Exception:
            BaseNode = None

        for extension in self.get_enabled():
            try:
                nodes = extension.get_nodes()
                if not nodes:
                    continue
                for node_type, node_cls in nodes.items():
                    if node_type in node_registry:
                        continue
                    if not isinstance(node_cls, type):
                        logger.warning(
                            "Extension '%s' offered node '%s' as %s, not a class - skipped.",
                            extension.name, node_type, type(node_cls).__name__)
                        continue
                    # Must be a real BaseNode subclass. video_manager offers a
                    # plain class with a node_type but no display_name, no ports
                    # and no from_dict; admitting it crashed list_available_nodes
                    # with AttributeError and took the entire node palette down
                    # for every user. A malformed contribution should cost its
                    # author one node and a clear log line, nothing more.
                    if BaseNode is not None and not issubclass(node_cls, BaseNode):
                        logger.warning(
                            "Extension '%s' node '%s' (%s) does not subclass BaseNode "
                            "- skipped. Workflow nodes must extend "
                            "tubecli.nodes.base_node.BaseNode.",
                            extension.name, node_type, node_cls.__name__)
                        continue
                    node_registry[node_type] = node_cls
                    logger.info(f"Registered node '{node_type}' from extension '{extension.name}'")
            except Exception as e:
                logger.error(f"Error registering nodes for {extension.name}: {e}")

    # ── SKILL.md Collection ──────────────────────────────────

    def get_all_skill_mds(self) -> List[dict]:
        """Collect all SKILL.md content from enabled extensions for AI agents.
        Also collects extra skill MDs from extensions that provide them."""
        results = []
        for extension in self.get_enabled():
            try:
                content = extension.get_skill_md()
                if content:
                    results.append({
                        "extension": extension.name,
                        "version": extension.version,
                        "skill_md": content,
                    })
            except Exception:
                pass

            # Collect extra skill MDs (e.g., SKILL_WATCHER.md)
            try:
                if hasattr(extension, "get_extra_skill_mds"):
                    extras = extension.get_extra_skill_mds()
                    if extras:
                        results.extend(extras)
            except Exception:
                pass

        return results

    def get_all_telegram_actions(self) -> Dict[str, Any]:
        """Collect all Telegram action handlers from enabled extensions.
        Returns a dict of {action_name: handler_fn} merged from all extensions."""
        actions = {}
        for extension in self.get_enabled():
            try:
                ext_actions = extension.get_telegram_actions()
                if ext_actions:
                    for action_name, handler in ext_actions.items():
                        actions[action_name] = {
                            "handler": handler,
                            "extension": extension.name,
                        }
            except Exception:
                pass
        return actions

    # ── Git Install / Uninstall ──────────────────────────────

    def install_from_git(self, git_url: str, commit: Optional[str] = None) -> dict:
        """Clone a extension from git URL, validate, and register.

        Returns: {"status": "success"|"error", "extension": ..., "commit": ..., "message": ...}

        Installing an extension runs its code with this process's rights, so the
        caller must already be the owner: the HTTP routes sit behind the login gate
        in api/server.py (remote = session cookie; loopback = the machine itself).
        The URL check below is defence in depth, not the authorisation.

        `commit` (or a `#<full hash>` suffix on the URL) pins the install: the clone is
        moved to that commit and refused unless HEAD equals it, BEFORE the manifest is
        read or any dependency is installed. Every install is recorded in
        data/extension_provenance.json (source, commit, dependency-file hashes).
        """
        git_url, pin, bad = _split_pin(git_url, commit)
        bad = bad or _git_url_refusal(git_url)
        if bad:
            return {"status": "error", "message": bad}
        ext_dir = str(EXTENSIONS_EXTERNAL_DIR)
        os.makedirs(ext_dir, exist_ok=True)

        # Replace backslashes for cross-platform split
        normalized_url = git_url.replace("\\", "/")
        # Extract repo name from URL
        repo_name = normalized_url.rstrip("/").split("/")[-1]
        if repo_name.endswith(".git"):
            repo_name = repo_name[:-4]

        # Ensure repo_name is just the folder name, not an absolute path (e.g. C:)
        if ":" in repo_name:
            repo_name = repo_name.split(":")[-1]

        # Derive likely manifest name: repo slug → underscore format
        # e.g. "edu-video-studio" → "edu_video_studio"
        likely_manifest_name = repo_name.replace("-", "_").lower()

        target_dir = os.path.join(ext_dir, repo_name)

        # Check if already installed — by BOTH repo name AND manifest name
        if os.path.isdir(target_dir):
            return {"status": "error", "message": f"Extension directory '{repo_name}' already exists. Uninstall first."}

        # Also check by manifest name (e.g. edu_video_studio vs edu-video-studio)
        if likely_manifest_name != repo_name:
            manifest_dir = os.path.join(ext_dir, likely_manifest_name)
            if os.path.isdir(manifest_dir):
                return {"status": "error", "message": f"Extension '{likely_manifest_name}' already exists. Uninstall first."}

        # Scan all existing extensions by manifest name to prevent duplicates
        if os.path.isdir(ext_dir):
            for entry in os.listdir(ext_dir):
                entry_path = os.path.join(ext_dir, entry)
                if not os.path.isdir(entry_path):
                    continue
                manifest_file = os.path.join(entry_path, "tubecli-extension.json")
                if os.path.exists(manifest_file):
                    try:
                        with open(manifest_file, "r", encoding="utf-8-sig") as f:
                            existing_manifest = json.load(f)
                        existing_name = existing_manifest.get("name", "").replace("-", "_").lower()
                        if existing_name and existing_name == likely_manifest_name:
                            return {"status": "error", "message": f"Extension '{existing_name}' is already installed (in folder '{entry}'). Uninstall first."}
                    except Exception:
                        continue

        # Git clone
        try:
            result = subprocess.run(
                # `--` ends option parsing: a URL can never be read as a git option.
                ["git", "clone", "--depth", "1", "--", git_url, target_dir],
                capture_output=True, text=True, timeout=120,
            )
            if result.returncode != 0:
                return {"status": "error", "message": f"Git clone failed: {_scrub_git(result.stderr)}"}
        except FileNotFoundError:
            return {"status": "error", "message": "Git is not installed or not in PATH."}
        except subprocess.TimeoutExpired:
            return {"status": "error", "message": "Git clone timed out (120s)."}

        # Pinned: move to the reviewed commit before ANYTHING from the repo is read or run.
        if pin:
            pin_error = _checkout_pin(target_dir, pin)
            if pin_error:
                _remove_tree(target_dir)
                return {"status": "error", "message": pin_error}

        # Validate manifest
        manifest_file = os.path.join(target_dir, "tubecli-extension.json")
        if not os.path.exists(manifest_file):
            _remove_tree(target_dir)
            return {"status": "error", "message": "No tubecli-extension.json found in repository."}

        try:
            with open(manifest_file, "r", encoding="utf-8-sig") as f:
                manifest = json.load(f)
        except Exception as e:
            _remove_tree(target_dir)
            return {"status": "error", "message": f"Invalid tubecli-extension.json: {e}"}

        errors = validate_manifest(manifest)
        if errors:
            _remove_tree(target_dir)
            return {"status": "error", "message": f"Manifest validation failed: {'; '.join(errors)}"}

        # Rename folder from git repo slug to manifest name if different
        manifest_name = manifest.get("name", repo_name)
        if manifest_name and manifest_name != repo_name:
            new_target_dir = os.path.join(ext_dir, manifest_name)
            if os.path.isdir(new_target_dir):
                _remove_tree(target_dir)
                return {"status": "error", "message": f"Extension '{manifest_name}' already exists. Uninstall first."}
            try:
                os.rename(target_dir, new_target_dir)
                target_dir = new_target_dir
                manifest_file = os.path.join(target_dir, "tubecli-extension.json")
            except OSError as e:
                logger.warning(f"Could not rename extension dir: {e}")

        # Install Python dependencies if requirements.txt exists
        req_file = os.path.join(target_dir, "requirements.txt")
        if os.path.exists(req_file):
            try:
                subprocess.run(
                    [sys.executable, "-m", "pip", "install", "-r", req_file, "--quiet"],
                    capture_output=True, timeout=120,
                )
            except Exception as e:
                logger.warning(f"Failed to install extension python dependencies: {e}")

        # Install Node.js dependencies if package.json exists
        pkg_file = os.path.join(target_dir, "package.json")
        if os.path.exists(pkg_file):
            try:
                print(f"📦 Installing Node.js dependencies for {manifest['name']}...")
                _run_node_tool("npm", ["install", "--no-audit", "--no-fund"],
                               cwd=target_dir, timeout=180,
                               label=f"{manifest['name']} node deps")

                # Check if playwright is a dependency and install its browsers
                with open(pkg_file, "r", encoding="utf-8") as f:
                    pkg_data = json.load(f)
                    deps = {**pkg_data.get("dependencies", {}), **pkg_data.get("devDependencies", {})}
                    
                    if "playwright" in deps or "playwright-with-fingerprints" in deps:
                        print(f"🎭 Installing Playwright browsers for {manifest['name']}...")
                        _run_node_tool("npx", ["playwright", "install", "chromium"],
                                       cwd=target_dir, timeout=300,
                                       label=f"{manifest['name']} playwright browsers")
                    
            except Exception as e:
                logger.warning(f"Failed to install extension node dependencies: {e}")

        # Load the extension
        extension = self._load_external_extension(target_dir, manifest)
        if not extension:
            _remove_tree(target_dir)
            return {"status": "error", "message": "Failed to load extension module."}

        # Its code is now loaded: record what it is before anything else can go wrong.
        prov = _provenance_entry(git_url, target_dir, pin)
        _record_provenance(extension.name, prov)

        # Register and enable
        self.register(extension)
        extension.on_install()
        self.enable(extension.name)

        return {
            "status": "success",
            "extension": extension.to_dict(),
            "commit": prov["commit"],
            "pinned": bool(pin),
            "message": f"Extension '{extension.name}' v{extension.version} installed and enabled"
                       f" (commit {prov['commit'][:12] or 'unknown'}{', pinned' if pin else ''}).",
        }

    def update_extension(self, name: str) -> dict:
        """Update an external extension from Git and reinstall dependencies."""
        extension = self._extensions.get(name)
        if not extension:
            # Try slugified version
            normalized = name.replace(" ", "_").lower()
            extension = self._extensions.get(normalized)
            
        if not extension:
            # Try case-insensitive name or display name comparison
            for e in self.get_all():
                if e.name.lower() == name.lower():
                    extension = e
                    break
                manifest = e.get_manifest()
                if manifest.get("display_name", "").lower() == name.lower():
                    extension = e
                    break
                if manifest.get("name", "").lower() == name.lower():
                    extension = e
                    break

        if not extension:
            return {"status": "error", "message": f"Extension '{name}' not found."}

        # Normalize name for subsequent operations
        name = extension.name

        if extension.extension_type != "external":
            return {"status": "error", "message": f"Cannot update system extension '{name}'."}

        target_dir = extension.extension_dir
        if not target_dir or not os.path.exists(target_dir):
            return {"status": "error", "message": "Extension directory not found."}

        # A pinned extension stays on its reviewed commit: updating it means choosing a
        # new commit on purpose (reinstall with that hash), never "whatever main is now".
        prev_prov = read_provenance(name) or {}
        if prev_prov.get("pinned"):
            return {"status": "error", "pinned": True, "commit": prev_prov.get("commit", ""),
                    "message": (f"Extension '{name}' is pinned to commit "
                                f"{str(prev_prov.get('commit', ''))[:12]} and is not updated "
                                "automatically. Reinstall it with the new commit hash to move the pin.")}

        # Update via Git if .git is present
        git_dir = os.path.join(target_dir, ".git")
        if os.path.exists(git_dir) and not _is_git_worktree(target_dir):
            # Có .git nhưng hỏng (thư mục rỗng / chép dở — «fatal: not a git repository: (NULL)», 17/12/2026):
            # coi như KHÔNG cài bằng git để trang Chợ tải bản từ Chợ đè lên thay vì kẹt mãi ở lỗi git pull.
            logger.warning(f"Extension '{name}' has a broken .git — not a git checkout, update from the Market instead")
            return {"status": "error", "broken_git": True,
                    "message": "Currently only extensions installed via Git can be updated."}
        if os.path.exists(git_dir):
            try:
                logger.info(f"Updating extension '{name}' via git stash & pull...")
                # Safe Git update sequence
                subprocess.run(["git", "stash"], cwd=target_dir, capture_output=True, timeout=30)
                
                branch = get_git_tracking_branch(target_dir)
                result = subprocess.run(
                    ["git", "pull", "origin", branch],
                    cwd=target_dir, capture_output=True, text=True, timeout=120
                )
                
                subprocess.run(["git", "stash", "pop"], cwd=target_dir, capture_output=True, timeout=30)
                
                if result.returncode != 0:
                    return {"status": "error", "message": f"Git pull failed: {_scrub_git(result.stderr)}"}
            except Exception as e:
                return {"status": "error", "message": f"Git pull error: {e}"}
        else:
            return {"status": "error", "message": "Currently only extensions installed via Git can be updated."}

        # Install Python dependencies if requirements.txt exists
        req_file = os.path.join(target_dir, "requirements.txt")
        if os.path.exists(req_file):
            try:
                subprocess.run(
                    [sys.executable, "-m", "pip", "install", "-r", req_file, "--quiet"],
                    capture_output=True, timeout=120,
                )
            except Exception as e:
                logger.warning(f"Failed to install extension python dependencies during update: {e}")

        # Install Node.js dependencies if package.json exists
        pkg_file = os.path.join(target_dir, "package.json")
        if os.path.exists(pkg_file):
            try:
                print(f"📦 Updating Node.js dependencies for {name}...")
                _run_node_tool("npm", ["install", "--no-audit", "--no-fund"],
                               cwd=target_dir, timeout=180,
                               label=f"{name} node deps update")
            except Exception as e:
                logger.warning(f"Failed to update node dependencies: {e}")

        # Nạp lại NÓNG (xem hot_reload): gỡ route cũ, quên module cũ, nạp mã mới —
        # KHÔNG khởi động lại cả TubeCLI. Không nạp nóng được thì nói rõ để bên gọi
        # hẹn khởi động lại.
        if not os.path.exists(os.path.join(target_dir, "tubecli-extension.json")):
            return {"status": "error", "message": "manifest not found after update"}
        source = prev_prov.get("source", "")
        if not source:
            try:
                source = subprocess.run(["git", "config", "--get", "remote.origin.url"], cwd=target_dir,
                                        capture_output=True, text=True, timeout=15).stdout.strip()
            except Exception:
                source = ""
        prov = _provenance_entry(source, target_dir, "", previous=prev_prov)
        _record_provenance(name, prov)
        hr = self.hot_reload(name)
        current = self._extensions.get(name) or extension
        return {
            "status": "success",
            "extension": current.to_dict(),
            "commit": prov["commit"],
            "previous_commit": prov.get("previous_commit", ""),
            "reloaded": bool(hr.get("reloaded")),
            "reload": hr,
            "message": (f"Extension '{name}' updated to v{current.version} and reloaded in place — no restart."
                        if hr.get("reloaded") else
                        f"Extension '{name}' updated; a restart is needed to load it ({hr.get('reason')})."),
        }

    def uninstall(self, name: str) -> dict:
        """Remove an external extension.

        Returns: {"status": "success"|"error", "message": ...}
        """
        extension = self._extensions.get(name)
        if not extension:
            return {"status": "error", "message": f"Extension '{name}' not found."}

        if extension.extension_type != "external":
            return {"status": "error", "message": f"Cannot uninstall system extension '{name}'. Use disable instead."}

        # Call lifecycle hook
        try:
            extension.on_uninstall()
        except Exception:
            pass

        # Disable first
        self.disable(name)

        # Remove from registry
        del self._extensions[name]

        # Remove config
        if name in self._config:
            del self._config[name]
            self._save_config()

        # Remove directory
        if extension.extension_dir and os.path.isdir(extension.extension_dir):
            try:
                shutil.rmtree(extension.extension_dir)
            except Exception as e:
                return {"status": "error", "message": f"Extension disabled but failed to remove directory: {e}"}

        _record_provenance(name, None)
        return {"status": "success", "message": f"Extension '{name}' uninstalled."}


# Global singleton
extension_manager = ExtensionManager()
