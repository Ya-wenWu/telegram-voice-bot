"""Shared helpers for tests of the root-level bridge (``bot_bridge.py`` / ``bridge_lib``)."""

import logging
import sys
from contextlib import contextmanager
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


@contextmanager
def bridge_import_env(monkeypatch, tmp_path):
    """Prepare the process so ``import bot_bridge`` / ``import bridge_lib.*`` is safe in a test.

    ``bridge_lib.compat`` reads its configuration from the environment at import time and
    re-points every root StreamHandler at stderr (right for the CLI, wrong for pytest's
    capture handler), so the env is set first, stale bridge modules are dropped, and the
    root handlers are hidden while the ``with`` body performs the import.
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
        yield
    finally:
        root.handlers = saved_handlers


def forget_bridge_modules() -> None:
    _purge_bridge_modules()
