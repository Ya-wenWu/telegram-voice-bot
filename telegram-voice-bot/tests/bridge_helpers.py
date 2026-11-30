"""Shared helpers for tests of the root-level bridge (``bot_bridge.py`` / ``bridge_lib``)."""

import importlib
import logging
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
BRIDGE_PRESENT = (REPO_ROOT / "bridge_lib").is_dir()


def _purge_bridge_modules() -> None:
    for name in [
        m
        for m in sys.modules
        if m in ("bot_bridge", "bridge_lib") or m.startswith("bridge_lib.")
    ]:
        sys.modules.pop(name, None)


def import_bridge(monkeypatch, tmp_path, module: str):
    """Import a bridge module fresh, bound to a throwaway state file.

    ``bridge_lib.compat`` reads its configuration from the environment at import time and
    re-points every root StreamHandler at stderr (right for the CLI, wrong for pytest's
    capture handler), so the env is set first and the root handlers are hidden meanwhile.
    """
    monkeypatch.setenv("BOT_STATE_FILE", str(tmp_path / "state.json"))
    monkeypatch.setenv("BOT_REPO_DIR", str(REPO_ROOT / "telegram-voice-bot"))
    monkeypatch.setenv("DEPLOYMENT_PROFILE", "high")
    monkeypatch.setenv("TIMEZONE", "Asia/Taipei")
    monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:6399/0")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.syspath_prepend(str(REPO_ROOT))
    _purge_bridge_modules()
    root = logging.getLogger()
    saved_handlers = root.handlers[:]
    root.handlers = []
    try:
        return importlib.import_module(module)
    finally:
        root.handlers = saved_handlers


def forget_bridge_modules() -> None:
    _purge_bridge_modules()
