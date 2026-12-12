"""Regression tests for the Web Voice Bot bridge CLI (``bot_bridge.py`` at the repo root).

``main()`` is called in-process with the same argv/stdin/stdout contract ``server.ts`` uses,
against a throwaway state file. Only commands that never reach Redis, Gemini or TTS are
exercised, so the suite needs no network and no services.
"""

import asyncio
import io
import json
import sys

import pytest
from bridge_helpers import BRIDGE_PRESENT, bridge_import_env, forget_bridge_modules

DAY = "2026-11-30"

pytestmark = pytest.mark.skipif(
    not BRIDGE_PRESENT, reason="bot_bridge.py not present (bot-only checkout)"
)


@pytest.fixture
def bridge_env(tmp_path, monkeypatch, capsys):
    """Callable ``run(cmd, payload) -> (exit_code, result)`` bound to a fresh state file."""
    # The test user must be allowlisted explicitly: there is no built-in default identity.
    monkeypatch.setenv("ALLOWED_USER_IDS", "123456")
    with bridge_import_env(monkeypatch, tmp_path):
        import bot_bridge as bridge

    def run(cmd=None, payload=None):
        monkeypatch.setattr(sys, "argv", ["bot_bridge.py"] + ([cmd] if cmd else []))
        monkeypatch.setattr(
            sys,
            "stdin",
            io.StringIO(json.dumps(payload) if payload is not None else ""),
        )
        capsys.readouterr()  # drop output from earlier calls in the same test
        code = 0
        try:
            asyncio.run(bridge.main())
        except SystemExit as exc:
            code = exc.code
        out = capsys.readouterr().out.strip()
        return code, (json.loads(out) if out else None)

    yield run
    forget_bridge_modules()


def prepare(run, text, **extra):
    payload = {"userId": 123456, "chatId": "c1", "text": text, **extra}
    code, result = run("prepare", payload)
    assert code == 0
    return result


class TestDispatch:
    def test_missing_command_exits_nonzero(self, bridge_env):
        code, result = bridge_env()
        assert code == 1
        assert result == {"ok": False, "error": "Missing command"}

    def test_unknown_command(self, bridge_env):
        code, result = bridge_env("wat")
        assert code == 0
        assert result == {"ok": False, "error": "Unknown command: wat"}

    def test_bots_list_contains_default(self, bridge_env):
        code, result = bridge_env("bots", {"action": "list"})
        assert code == 0
        assert result["ok"] is True
        assert result["activeBots"][0]["botId"] == "default"

    def test_bots_rejects_unsupported_action_and_default_removal(self, bridge_env):
        _, bad = bridge_env("bots", {"action": "zap"})
        assert bad == {"ok": False, "error": "Unsupported action: zap"}
        _, rm = bridge_env("bots", {"action": "remove", "botId": "default"})
        assert rm["ok"] is False
        assert rm["activeBots"][0]["botId"] == "default"


class TestSlashCommands:
    def test_unauthorized_user_is_rejected(self, bridge_env):
        _, result = bridge_env(
            "prepare", {"userId": 999, "text": "/start", "chatId": "c1"}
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
        assert "白名單：****（共 1 個）" in reply
        assert "123456" not in reply

    def test_reset_clears_memory(self, bridge_env):
        bridge_env(
            "sync_history",
            {
                "chatId": "c1",
                "dayKey": DAY,
                "turns": [{"userText": "hi", "reply": "hello", "dayKey": DAY}],
            },
        )
        _, before = bridge_env("history", {"chatId": "c1", "dayKey": DAY})
        assert len(before["history"]) == 2

        result = prepare(bridge_env, "/reset")
        assert result["reply"] == "已清除目前的對話記憶，我們可以重新開始新的話題！"
        assert result["history"] == []

        _, after = bridge_env("history", {"chatId": "c1", "dayKey": DAY})
        assert after["history"] == [] and after["turns"] == []

    def test_empty_message_is_handled_without_reply(self, bridge_env):
        result = prepare(bridge_env, "   ")
        assert result == {"ok": False, "handled": True, "reason": "Empty message."}


class TestStateCommands:
    def test_config_clamps_numbers_and_ignores_unknown_keys(self, bridge_env):
        _, result = bridge_env(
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
        _, synced = bridge_env(
            "sync_history", {"chatId": "s1", "dayKey": DAY, "turns": turns}
        )
        assert synced["ok"] is True
        assert synced["syncedTurns"] == 5  # capped at MAX_DAILY_ROUND_TRIPS
        assert synced["historyMessages"] == 10

        _, hist = bridge_env("history", {"chatId": "s1", "dayKey": DAY})
        assert [t["userText"] for t in hist["turns"]] == [f"u{i}" for i in range(2, 7)]
        assert hist["history"][0] == {"role": "user", "content": "u2"}
        assert hist["history"][-1] == {"role": "assistant", "content": "r6"}

    def test_sync_history_requires_list(self, bridge_env):
        _, result = bridge_env("sync_history", {"turns": "x"})
        assert result == {"ok": False, "error": "turns must be a list"}


class TestNoDefaultIdentity:
    """A fresh install must deny everyone until the operator names who may use the bot."""

    def test_unconfigured_allowlist_denies_everyone(
        self, tmp_path, monkeypatch, capsys
    ):
        monkeypatch.delenv("ALLOWED_USER_IDS", raising=False)
        with bridge_import_env(monkeypatch, tmp_path):
            import bot_bridge as bridge

        monkeypatch.setattr(sys, "argv", ["bot_bridge.py", "prepare"])
        monkeypatch.setattr(
            sys,
            "stdin",
            io.StringIO(json.dumps({"userId": 123456, "chatId": "c", "text": "hi"})),
        )
        asyncio.run(bridge.main())
        result = json.loads(capsys.readouterr().out.strip())
        forget_bridge_modules()
        assert result.get("rejected") is True

    def test_legacy_saved_default_is_not_trusted(self, tmp_path, monkeypatch):
        monkeypatch.delenv("ALLOWED_USER_IDS", raising=False)
        with bridge_import_env(monkeypatch, tmp_path):
            from bridge_lib import botstate, compat

            compat.STATE_FILE.write_text(
                json.dumps({"config": {"ALLOWED_USER_IDS": "123456"}}), encoding="utf-8"
            )
            botstate.STATE_FILE = compat.STATE_FILE
            state = botstate.load_state()
        forget_bridge_modules()
        assert state["config"]["ALLOWED_USER_IDS"] == ""


class TestSensitiveOutputIsMasked:
    """The allowlist and user/chat identifiers must never appear in replies or returned logs."""

    ALLOWLIST = "135791,246802"

    @pytest.fixture
    def configured(self, bridge_env):
        _, result = bridge_env("config", {"ALLOWED_USER_IDS": self.ALLOWLIST})
        assert result["ok"] is True
        return bridge_env

    def test_status_masks_the_allowlist(self, configured):
        result = prepare(configured, "/status", userId=135791, chatId="chat-secret-77")
        reply = result["reply"]
        assert "白名單：****（共 2 個）" in reply
        for secret in ("135791", "246802"):
            assert secret not in reply
        assert "135791" not in json.dumps(
            result
        ) and "chat-secret-77" not in json.dumps(result)

    @pytest.mark.parametrize("cmd", ["prepare", "check_access"])
    def test_rejection_does_not_leak_allowlist_or_ids(self, configured, cmd):
        _, result = configured(
            cmd, {"userId": 987654, "chatId": "chat-secret-77", "text": "hi"}
        )
        assert result["rejected"] is True
        dumped = json.dumps(result)
        for secret in ("135791", "246802", "987654", "chat-secret-77"):
            assert secret not in dumped
        assert any("allowlist=****（共 2 個）" in line for line in result["logs"])

    @pytest.mark.parametrize("text", ["/status", "/reset", "/start"])
    def test_slash_command_logs_do_not_contain_ids(self, configured, text):
        result = prepare(configured, text, userId=135791, chatId="chat-secret-77")
        dumped = json.dumps(result)
        assert "chat-secret-77" not in dumped and "135791" not in dumped
        assert any("chat_id=****" in line for line in result["logs"])

    def test_normal_prepare_response_does_not_carry_allowlist(self, configured):
        """The quota-exhausted branch in server.ts spreads the whole prepare result to the client."""
        result = prepare(configured, "你好", userId=135791, chatId="chat-secret-77")
        assert result["ok"] is True and result["handled"] is False
        dumped = json.dumps(result)
        for secret in ("135791", "246802", "ALLOWED_USER_IDS"):
            assert secret not in dumped
        assert "chat-secret-77" not in dumped

    def test_history_response_does_not_echo_chat_id(self, configured):
        _, result = configured(
            "history", {"botId": "default", "chatId": "chat-secret-77"}
        )
        assert result["ok"] is True
        assert "chat-secret-77" not in json.dumps(result)

    def test_masked_count_hides_content_and_length(self, bridge_env):
        from bridge_lib.masking import MASK, masked_count

        assert masked_count([123456, 7]) == f"{MASK}（共 2 個）"
        assert masked_count([]) == f"{MASK}（共 0 個）"
        assert "123456" not in masked_count([123456])
        # same output for different values/lengths: nothing about the content leaks
        assert masked_count([1]) == masked_count([999999999999])
