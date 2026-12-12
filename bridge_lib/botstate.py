"""Bot registry, day-scoped chat state and its on-disk persistence for bot_bridge."""

import json
import logging
import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows
    fcntl = None  # type: ignore[assignment]

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore[assignment]

from bridge_lib.compat import (
    ACTIVE_PROFILE,
    DEFAULT_BOT_ENTRY,
    DEFAULT_CONFIG,
    LEGACY_DEFAULT_ALLOWLIST,
    MAX_DAILY_ROUND_TRIPS,
    STATE_FILE,
    STATE_SCHEMA_VERSION,
    ConversationStore,
)

logger = logging.getLogger(__name__)

_SAFE_BOT_ID_RE = re.compile(r"[^a-zA-Z0-9_-]+")


def sanitize_bot_id(raw: object) -> str:
    cleaned = _SAFE_BOT_ID_RE.sub("-", str(raw or "").strip()).strip("-").lower()
    return cleaned[:32] or "default"


def _storage_chat_key(bot_id: str, chat_id: str) -> str:
    """Keep legacy raw chat_id key for 'default' bot so existing same-day turns stay intact."""
    safe_bot = sanitize_bot_id(bot_id)
    return chat_id if safe_bot == "default" else f"{safe_bot}:{chat_id}"


def _make_bot_entry(item: dict, bid: str, default_voice: str) -> dict:
    return {
        "botId": bid,
        "name": str(item.get("name") or bid).strip()[:48] or bid,
        "ttsVoice": str(item.get("ttsVoice") or default_voice).strip() or default_voice,
        "weight": max(1, min(10, int(item.get("weight", 1) or 1))),
        "enabled": bool(item.get("enabled", True)),
    }


def _collect_bot_entries(raw_bots: object, default_voice: str) -> list[dict]:
    entries: list[dict] = []
    if not isinstance(raw_bots, list):
        return entries
    seen: set[str] = set()
    for item in raw_bots:
        if not isinstance(item, dict):
            continue
        bid = sanitize_bot_id(item.get("botId"))
        if bid in seen:
            continue
        seen.add(bid)
        entries.append(_make_bot_entry(item, bid, default_voice))
    return entries


def _normalize_bots(raw_bots: object, default_voice: str) -> list[dict]:
    entries = _collect_bot_entries(raw_bots, default_voice)
    if not any(e["botId"] == "default" for e in entries):
        entries.insert(
            0,
            {
                **DEFAULT_BOT_ENTRY,
                "ttsVoice": default_voice,
            },
        )
    # Strictly enforce 1C/1G single-bot ceiling when effective RAM <= 1 GB
    if ACTIVE_PROFILE.mode == "constrained_1c1g":
        return [entries[0]]
    return entries[: ACTIVE_PROFILE.max_bots]


def _resolve_bot_config(state: dict, bot_id: str) -> tuple[str, dict]:
    safe_bot = sanitize_bot_id(bot_id)
    cfg = dict(state["config"])
    for b in state.get("bots", []):
        if b.get("botId") == safe_bot:
            if b.get("ttsVoice"):
                cfg["TTS_VOICE"] = str(b["ttsVoice"])
            return safe_bot, cfg
    return "default", cfg


def current_day_key(override: str | None = None) -> str:
    """Return YYYY-MM-DD in configured timezone (default Asia/Taipei), honoring a valid client dayKey."""
    if override and re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(override).strip()):
        return str(override).strip()
    tz_name = os.environ.get("TIMEZONE", "Asia/Taipei").strip() or "Asia/Taipei"
    if ZoneInfo is not None:
        try:
            return datetime.now(ZoneInfo(tz_name)).strftime("%Y-%m-%d")
        except Exception:  # noqa: BLE001
            logger.debug(
                "Invalid timezone %s, falling back to local UTC offset", tz_name
            )
    return datetime.now(UTC).astimezone().strftime("%Y-%m-%d")


@contextmanager
def _state_lock() -> Iterator[None]:
    """Advisory file lock around state reads/writes to prevent torn JSON under concurrency.

    If the lock cannot be taken (read-only dir, no fcntl) the body still runs unlocked.
    Errors raised by the body propagate unchanged.
    """
    lock_path = STATE_FILE.with_suffix(".lock")
    lock_fd = None
    try:
        try:
            lock_path.parent.mkdir(parents=True, exist_ok=True)
            lock_fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR, 0o600)
            if fcntl is not None:
                fcntl.flock(lock_fd, fcntl.LOCK_EX)
        except OSError:
            pass
        yield
    finally:
        if lock_fd is not None:
            try:
                if fcntl is not None:
                    fcntl.flock(lock_fd, fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                os.close(lock_fd)
            except OSError:
                pass


def _purge_stale_chats(
    chats: dict[str, list[dict]],
    turns_map: dict[str, list[dict]],
    chat_days: dict[str, str],
    today_key: str,
) -> bool:
    """Drop chats whose recorded day is not today."""
    stale_chat_ids = [
        cid
        for cid in set(list(chats.keys()) + list(turns_map.keys()))
        if chat_days.get(cid) and chat_days.get(cid) != today_key
    ]
    for cid in stale_chat_ids:
        chats.pop(cid, None)
        turns_map.pop(cid, None)
        chat_days.pop(cid, None)
    return bool(stale_chat_ids)


def _cap_chat_messages(
    chats: dict[str, list[dict]], chat_days: dict[str, str], today_key: str
) -> bool:
    """FIFO-cap each chat to MAX_DAILY_ROUND_TRIPS pairs and stamp missing day keys."""
    changed = False
    max_pairs = MAX_DAILY_ROUND_TRIPS * 2
    for cid, msgs in list(chats.items()):
        if len(msgs) > max_pairs:
            chats[cid] = msgs[-max_pairs:]
            changed = True
        if cid not in chat_days and msgs:
            chat_days[cid] = today_key
            changed = True
    return changed


def _prune_turns(turns_map: dict[str, list[dict]], today_key: str) -> bool:
    """Keep only today's turns, at most MAX_DAILY_ROUND_TRIPS per chat."""
    changed = False
    for cid, turn_list in list(turns_map.items()):
        same_day = [
            t for t in turn_list if not t.get("dayKey") or t.get("dayKey") == today_key
        ]
        if len(same_day) > MAX_DAILY_ROUND_TRIPS:
            same_day = same_day[-MAX_DAILY_ROUND_TRIPS:]
        if len(same_day) != len(turn_list):
            turns_map[cid] = same_day
            changed = True
    return changed


def _enforce_daily_retention(state: dict, today_key: str) -> bool:
    """Purge prior-day chats and enforce MAX_DAILY_ROUND_TRIPS (<= 5 turns) FIFO cap."""
    chat_days: dict[str, str] = state.setdefault("chat_days", {})
    chats: dict[str, list[dict]] = state.setdefault("chats", {})
    turns_map: dict[str, list[dict]] = state.setdefault("turns", {})

    purged = _purge_stale_chats(chats, turns_map, chat_days, today_key)
    capped = _cap_chat_messages(chats, chat_days, today_key)
    pruned = _prune_turns(turns_map, today_key)
    return purged or capped or pruned


def load_state(day_key: str | None = None) -> dict:
    today = current_day_key(day_key)
    with _state_lock():
        if STATE_FILE.exists():
            try:
                data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
                cfg = {**DEFAULT_CONFIG, **data.get("config", {})}
                if str(cfg["ALLOWED_USER_IDS"]).strip() == LEGACY_DEFAULT_ALLOWLIST:
                    # Old installs saved the guessable built-in default; treat it as unconfigured.
                    logger.warning(
                        "Replacing legacy default allowlist with the configured one"
                    )
                    cfg["ALLOWED_USER_IDS"] = DEFAULT_CONFIG["ALLOWED_USER_IDS"]
                state = {
                    "schema_version": STATE_SCHEMA_VERSION,
                    "config": cfg,
                    "bots": _normalize_bots(data.get("bots"), str(cfg["TTS_VOICE"])),
                    "chats": data.get("chats", {}),
                    "turns": data.get("turns", {}),
                    "chat_days": data.get("chat_days", {}),
                    "req_counter": int(data.get("req_counter", 1000)),
                }
                if _enforce_daily_retention(state, today):
                    _write_state_atomic(state)
                return state
            except Exception:
                logger.debug(
                    "Failed to load state file %s; initializing fresh state",
                    STATE_FILE,
                    exc_info=True,
                )
    return {
        "schema_version": STATE_SCHEMA_VERSION,
        "config": dict(DEFAULT_CONFIG),
        "bots": _normalize_bots([], str(DEFAULT_CONFIG["TTS_VOICE"])),
        "chats": {},
        "turns": {},
        "chat_days": {},
        "req_counter": 1000,
    }


def _write_state_atomic(state: dict) -> None:
    """Write JSON atomically (temp sibling + fsync + os.replace) so restarts never corrupt state."""
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(state, ensure_ascii=False, indent=2)
    tmp_path = STATE_FILE.with_name(f".{STATE_FILE.name}.{os.getpid()}.tmp")
    # 0o600 from creation: the state holds the allowlist and chat history, so never rely on umask.
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(serialized)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp_path, STATE_FILE)


def save_state(state: dict) -> None:
    with _state_lock():
        _write_state_atomic(state)


def parse_allowed_ids(raw: str) -> list[int]:
    ids: list[int] = []
    for part in str(raw).split(","):
        part = part.strip()
        if part.isdigit():
            ids.append(int(part))
    return ids


def load_store_for_chat(state: dict, storage_key: str) -> ConversationStore:
    max_turns = int(state["config"]["CONVERSATION_MAX_TURNS"])
    store = ConversationStore(max_turns=max_turns)
    raw_history = state["chats"].get(storage_key, [])
    for i in range(0, len(raw_history) - 1, 2):
        store.append_turn(
            storage_key, raw_history[i]["content"], raw_history[i + 1]["content"]
        )
    return store
