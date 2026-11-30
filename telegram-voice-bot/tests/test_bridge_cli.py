"""Regression tests for the Web Voice Bot bridge CLI (``bot_bridge.py`` at the repo root).

Each test runs the real script in a subprocess against a throwaway state file, exactly as
``server.ts`` does. Only commands that never reach Redis, Gemini or TTS are exercised, so
the suite needs no network and no services.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
BRIDGE = REPO_ROOT / "bot_bridge.py"
DAY = "2026-11-30"

pytestmark = pytest.mark.skipif(
    not BRIDGE.exists(), reason="bot_bridge.py not present (bot-only checkout)"
)


@pytest.fixture
def bridge_env(tmp_path):
    env = {
        **os.environ,
        "BOT_STATE_FILE": str(tmp_path / "state.json"),
        "BOT_REPO_DIR": str(REPO_ROOT / "telegram-voice-bot"),
        "DEPLOYMENT_PROFILE": "high",
        "TIMEZONE": "Asia/Taipei",
        "REDIS_URL": "redis://127.0.0.1:6399/0",
    }
    env.pop("GEMINI_API_KEY", None)
    return env


def run_bridge(env, cmd=None, payload=None):
    args = [sys.executable, str(BRIDGE)] + ([cmd] if cmd else [])
    proc = subprocess.run(
        args,
        input=json.dumps(payload) if payload is not None else "",
        capture_output=True,
        text=True,
        cwd=str(REPO_ROOT),
        env=env,
        timeout=120,
        check=False,
    )
    out = proc.stdout.strip()
    return proc.returncode, (json.loads(out) if out else None)


def prepare(env, text, **extra):
    payload = {"userId": 123456, "chatId": "c1", "text": text, **extra}
    code, result = run_bridge(env, "prepare", payload)
    assert code == 0
    return result


class TestDispatch:
    def test_missing_command_exits_nonzero(self, bridge_env):
        code, result = run_bridge(bridge_env)
        assert code == 1
        assert result == {"ok": False, "error": "Missing command"}

    def test_unknown_command(self, bridge_env):
        code, result = run_bridge(bridge_env, "wat")
        assert code == 0
        assert result == {"ok": False, "error": "Unknown command: wat"}

    def test_bots_list_contains_default(self, bridge_env):
        code, result = run_bridge(bridge_env, "bots", {"action": "list"})
        assert code == 0
        assert result["ok"] is True
        assert result["activeBots"][0]["botId"] == "default"

    def test_bots_rejects_unsupported_action_and_default_removal(self, bridge_env):
        _, bad = run_bridge(bridge_env, "bots", {"action": "zap"})
        assert bad == {"ok": False, "error": "Unsupported action: zap"}
        _, rm = run_bridge(bridge_env, "bots", {"action": "remove", "botId": "default"})
        assert rm["ok"] is False
        assert rm["activeBots"][0]["botId"] == "default"


class TestSlashCommands:
    def test_unauthorized_user_is_rejected(self, bridge_env):
        _, result = run_bridge(
            bridge_env, "prepare", {"userId": 999, "text": "/start", "chatId": "c1"}
        )
        assert result["ok"] is False
        assert result["rejected"] is True
        assert result["reason"].startswith("Unauthorized.")

    def test_start(self, bridge_env):
        result = prepare(bridge_env, "/start")
        assert result["ok"] is True and result["handled"] is True
        assert result["reply"] == (
            "歡迎使用 Web Voice Bot！\n"
            "已完整取代 Telegram 介面，不需 BotFather Token 即可直接在網頁中使用：\n"
            "• 直接輸入文字提問，或點擊麥克風按鈕說話\n"
            "• 內建多輪對話記憶（Issue #26）與即時語音合成回覆（Edge-TTS + ffmpeg）\n"
            "• 輸入 /help 查看全部指令，或輸入 /reset 清空記憶"
        )
        assert result["audioBase64"] is None and result["sentences"] == []

    def test_help_text(self, bridge_env):
        assert prepare(bridge_env, "/help")["reply"] == (
            "可用指令清單：\n"
            "• /start — 顯示歡迎與系統簡介\n"
            "• /help — 查看指令說明\n"
            "• /status — 檢查目前的 TTS 引擎、記憶輪數與設定\n"
            "• /reset — 清除目前的對話記憶（ConversationStore）\n\n"
            "提示：你也可以點擊右側 Dynamic Config 即時切換語音聲線或測試 TTS 降級保護。"
        )

    def test_status_reports_bot_and_limits(self, bridge_env):
        reply = prepare(bridge_env, "/status")["reply"]
        assert "Web Voice Bot (default) 運行中" in reply
        assert "對話記憶：目前 0 / 5 輪" in reply
        assert "白名單：123456" in reply

    def test_reset_clears_memory(self, bridge_env):
        run_bridge(
            bridge_env,
            "sync_history",
            {
                "chatId": "c1",
                "dayKey": DAY,
                "turns": [{"userText": "hi", "reply": "hello", "dayKey": DAY}],
            },
        )
        _, before = run_bridge(bridge_env, "history", {"chatId": "c1", "dayKey": DAY})
        assert len(before["history"]) == 2

        result = prepare(bridge_env, "/reset")
        assert result["reply"] == "已清除目前的對話記憶，我們可以重新開始新的話題！"
        assert result["history"] == []

        _, after = run_bridge(bridge_env, "history", {"chatId": "c1", "dayKey": DAY})
        assert after["history"] == [] and after["turns"] == []

    def test_empty_message_is_handled_without_reply(self, bridge_env):
        result = prepare(bridge_env, "   ")
        assert result == {"ok": False, "handled": True, "reason": "Empty message."}


class TestStateCommands:
    def test_config_clamps_numbers_and_ignores_unknown_keys(self, bridge_env):
        _, result = run_bridge(
            bridge_env,
            "config",
            {"DAILY_REQUEST_LIMIT": "-4", "BOT_WORKERS": 0, "TTS_VOICE": " v ", "X": 1},
        )
        cfg = result["config"]
        assert cfg["DAILY_REQUEST_LIMIT"] == 0  # may be zero
        assert cfg["BOT_WORKERS"] == 1  # must stay >= 1
        assert cfg["TTS_VOICE"] == "v"
        assert "X" not in cfg

    def test_sync_history_roundtrip_filters_and_bounds(self, bridge_env):
        turns = [
            "not-a-dict",
            {"userText": "", "reply": "skipped: empty user text"},
            {"userText": "other day", "reply": "r", "dayKey": "2020-01-01"},
            {"userText": "rejected", "reply": "r", "rejected": True},
        ] + [{"userText": f"u{i}", "reply": f"r{i}"} for i in range(7)]
        _, synced = run_bridge(
            bridge_env, "sync_history", {"chatId": "s1", "dayKey": DAY, "turns": turns}
        )
        assert synced["ok"] is True
        assert synced["syncedTurns"] == 5  # capped at MAX_DAILY_ROUND_TRIPS
        assert synced["historyMessages"] == 10

        _, hist = run_bridge(bridge_env, "history", {"chatId": "s1", "dayKey": DAY})
        assert [t["userText"] for t in hist["turns"]] == [f"u{i}" for i in range(2, 7)]
        assert hist["history"][0] == {"role": "user", "content": "u2"}
        assert hist["history"][-1] == {"role": "assistant", "content": "r6"}

    def test_sync_history_requires_list(self, bridge_env):
        _, result = run_bridge(bridge_env, "sync_history", {"turns": "x"})
        assert result == {"ok": False, "error": "turns must be a list"}
