"""Unit tests for the pure state logic in ``bridge_lib.botstate``."""

import logging
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
pytestmark = pytest.mark.skipif(
    not (REPO_ROOT / "bridge_lib").is_dir(),
    reason="bridge_lib not present (bot-only checkout)",
)

DAY = "2026-11-30"
OLD_DAY = "2020-01-01"


@pytest.fixture
def botstate(tmp_path, monkeypatch):
    """Import bridge_lib.botstate with a throwaway state file and a fixed deployment profile."""
    monkeypatch.setenv("BOT_STATE_FILE", str(tmp_path / "state.json"))
    monkeypatch.setenv("BOT_REPO_DIR", str(REPO_ROOT / "telegram-voice-bot"))
    monkeypatch.setenv("DEPLOYMENT_PROFILE", "high")
    monkeypatch.syspath_prepend(str(REPO_ROOT))
    for name in [
        m for m in sys.modules if m == "bridge_lib" or m.startswith("bridge_lib.")
    ]:
        monkeypatch.delitem(sys.modules, name)
    # bridge_lib.compat re-points every root StreamHandler at stderr (right for the CLI, wrong
    # for pytest's capture handler), so hide the root handlers while it is imported.
    root = logging.getLogger()
    saved_handlers = root.handlers[:]
    root.handlers = []
    try:
        from bridge_lib import botstate as module
    finally:
        root.handlers = saved_handlers

    monkeypatch.setattr(
        module, "ACTIVE_PROFILE", SimpleNamespace(mode="high_concurrency", max_bots=3)
    )
    yield module
    for name in [
        m for m in sys.modules if m == "bridge_lib" or m.startswith("bridge_lib.")
    ]:
        sys.modules.pop(name, None)


class TestSanitizeBotId:
    def test_strips_unsafe_characters_and_lowercases(self, botstate):
        assert botstate.sanitize_bot_id("Bot One!") == "bot-one"

    def test_empty_falls_back_to_default(self, botstate):
        assert botstate.sanitize_bot_id("") == "default"
        assert botstate.sanitize_bot_id(None) == "default"

    def test_truncates_to_32_chars(self, botstate):
        assert len(botstate.sanitize_bot_id("a" * 80)) == 32

    def test_storage_key_keeps_legacy_key_for_default(self, botstate):
        assert botstate._storage_chat_key("default", "42") == "42"
        assert botstate._storage_chat_key("Bot A", "42") == "bot-a:42"


class TestNormalizeBots:
    def test_inserts_default_bot_first(self, botstate):
        bots = botstate._normalize_bots([], "voice-x")
        assert [b["botId"] for b in bots] == ["default"]
        assert bots[0]["ttsVoice"] == "voice-x"

    def test_dedupes_by_sanitized_id_and_skips_non_dicts(self, botstate):
        raw = [{"botId": "Odd Bot"}, "junk", {"botId": "odd bot"}, {"botId": "b"}]
        ids = [b["botId"] for b in botstate._normalize_bots(raw, "v")]
        assert ids == ["default", "odd-bot", "b"]

    def test_clamps_weight_and_truncates_name(self, botstate):
        raw = [
            {"botId": "heavy", "weight": 99},
            {"botId": "light", "weight": 0, "name": "N" * 80, "ttsVoice": "  "},
        ]
        by_id = {b["botId"]: b for b in botstate._normalize_bots(raw, "dv")}
        assert by_id["heavy"]["weight"] == 10
        assert by_id["light"]["weight"] == 1  # 0 is falsy -> default 1
        assert by_id["light"]["name"] == "N" * 48
        assert by_id["light"]["ttsVoice"] == "dv"

    def test_non_list_input_yields_only_default(self, botstate):
        assert [b["botId"] for b in botstate._normalize_bots("nope", "v")] == [
            "default"
        ]

    def test_profile_caps_the_number_of_bots(self, botstate):
        raw = [{"botId": f"b{i}"} for i in range(10)]
        assert len(botstate._normalize_bots(raw, "v")) == 3  # max_bots

    def test_constrained_profile_keeps_single_bot(self, botstate, monkeypatch):
        monkeypatch.setattr(
            botstate,
            "ACTIVE_PROFILE",
            SimpleNamespace(mode="constrained_1c1g", max_bots=8),
        )
        bots = botstate._normalize_bots([{"botId": "b"}], "v")
        assert [b["botId"] for b in bots] == ["default"]


def _state(**over):
    state = {"chats": {}, "turns": {}, "chat_days": {}}
    state.update(over)
    return state


class TestEnforceDailyRetention:
    def test_unchanged_state_reports_no_change(self, botstate):
        state = _state(
            chats={"a": [{"role": "user", "content": "x"}]},
            turns={"a": [{"dayKey": DAY}]},
            chat_days={"a": DAY},
        )
        assert botstate._enforce_daily_retention(state, DAY) is False

    def test_purges_chats_from_previous_days(self, botstate):
        state = _state(
            chats={"old": [{"role": "user", "content": "x"}], "new": []},
            turns={"old": [{"dayKey": OLD_DAY}]},
            chat_days={"old": OLD_DAY, "new": DAY},
        )
        assert botstate._enforce_daily_retention(state, DAY) is True
        assert "old" not in state["chats"] and "old" not in state["turns"]
        assert "old" not in state["chat_days"]
        assert "new" in state["chats"]

    def test_caps_messages_at_ten_and_stamps_missing_day(self, botstate):
        msgs = [{"role": "user", "content": str(i)} for i in range(14)]
        state = _state(chats={"c": msgs})
        assert botstate._enforce_daily_retention(state, DAY) is True
        assert [m["content"] for m in state["chats"]["c"]] == [
            str(i) for i in range(4, 14)
        ]
        assert state["chat_days"]["c"] == DAY

    def test_empty_chat_is_not_stamped(self, botstate):
        state = _state(chats={"c": []})
        assert botstate._enforce_daily_retention(state, DAY) is False
        assert "c" not in state["chat_days"]

    def test_prunes_turns_to_today_and_five_newest(self, botstate):
        turns = [{"dayKey": DAY, "n": i} for i in range(8)]
        turns += [{"n": "no-day-key"}, {"dayKey": OLD_DAY}]
        state = _state(turns={"c": turns}, chat_days={"c": DAY})
        assert botstate._enforce_daily_retention(state, DAY) is True
        kept = state["turns"]["c"]
        assert len(kept) == 5
        assert all(t.get("dayKey") in (None, DAY) for t in kept)
        assert kept[-1] == {"n": "no-day-key"}  # order preserved, oldest dropped


class TestStateLock:
    def test_body_error_propagates_unchanged(self, botstate):
        with pytest.raises(OSError, match="disk full"), botstate._state_lock():
            raise OSError("disk full")

    def test_runs_body_unlocked_when_lock_dir_is_unusable(self, botstate, monkeypatch):
        def boom(*_a, **_k):
            raise OSError("read-only")

        monkeypatch.setattr(os, "open", boom)
        ran = []
        with botstate._state_lock():
            ran.append(True)
        assert ran == [True]

    def test_save_and_load_roundtrip(self, botstate):
        state = botstate.load_state(DAY)
        state["req_counter"] = 1234
        botstate.save_state(state)
        assert botstate.load_state(DAY)["req_counter"] == 1234
