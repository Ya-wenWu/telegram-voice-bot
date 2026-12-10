import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))


@pytest.fixture(autouse=True)
def _reset_bot_guard():
    """Each test starts with a clean BotGuard.

    The guard tracks per-user request velocity in a module-level singleton. Handler
    tests reuse the same user id back to back, so without a reset the Nth test is
    quarantined as flooding and fails for reasons unrelated to what it tests.
    """
    from bot.bot_guard import default_bot_guard

    default_bot_guard.reset()
    yield
    default_bot_guard.reset()


@pytest.fixture(autouse=True)
def _no_external_network(monkeypatch):
    """Unit tests must never reach the internet (LLM, STT, TTS, Telegram, ...).

    Only loopback (in-process test servers, a refused local Redis) is allowed. A test that
    needs a real service belongs in an integration suite, not here.
    """
    import socket

    real_connect = socket.socket.connect

    def guarded(self, address):
        if isinstance(address, tuple):
            host = str(address[0])
            if host not in {"127.0.0.1", "::1", "localhost"}:
                raise OSError(f"external network blocked in unit tests: {host}")
        return real_connect(self, address)

    monkeypatch.setattr(socket.socket, "connect", guarded)
