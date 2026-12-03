"""Chat-flow bridge commands: history, access check, prepare and finalize."""

import logging
import time
from datetime import UTC, datetime

from bridge_lib.botstate import (
    _resolve_bot_config,
    _storage_chat_key,
    current_day_key,
    load_state,
    load_store_for_chat,
    parse_allowed_ids,
    sanitize_bot_id,
    save_state,
)
from bridge_lib.compat import (
    MAX_DAILY_ROUND_TRIPS,
    check_daily_quota,
    close_redis,
)
from bridge_lib.masking import MASK, masked_count
from bridge_lib.slash_commands import PrepareContext, log_lines, slash_command_response
from bridge_lib.voice import (
    LOG_REDACTION_SAMPLE,
    setup_capture_logger,
    split_sentences,
    synthesize_voice,
)

UNAUTHORIZED_REASON = "Unauthorized. (User ID is not in ALLOWED_USER_IDS)"


def cmd_history(payload: dict) -> dict:
    day_key = current_day_key(payload.get("dayKey"))
    state = load_state(day_key)
    bot_id = sanitize_bot_id(payload.get("botId", "default"))
    chat_id = str(payload.get("chatId", "123456"))
    storage_key = _storage_chat_key(bot_id, chat_id)
    history = state["chats"].get(storage_key, [])
    turns = state["turns"].get(storage_key, [])
    return {
        "ok": True,
        "botId": bot_id,
        "chatId": chat_id,
        "dayKey": day_key,
        "maxDailyTurns": MAX_DAILY_ROUND_TRIPS,
        "history": history,
        "turns": turns,
    }


def _build_synced_turn(
    item: dict, user_text: str, reply_text: str, index: int, day_key: str
) -> dict:
    return {
        "id": str(item.get("id") or f"synced-{index}"),
        "userId": int(item.get("userId") or 123456),
        "userText": user_text[:2000],
        "inputMode": "voice" if item.get("inputMode") == "voice" else "text",
        "isVoiceReply": bool(item.get("isVoiceReply", False)),
        "rejected": bool(item.get("rejected", False)),
        "blocked": bool(item.get("blocked", False)),
        "reply": reply_text[:4000] if reply_text else None,
        "reason": str(item.get("reason")) if item.get("reason") else None,
        "reqId": str(item.get("reqId") or "restored"),
        "elapsedMs": float(item.get("elapsedMs") or 0),
        "dayKey": day_key,
        "createdAt": str(item.get("createdAt") or datetime.now(UTC).isoformat()),
    }


def _parse_synced_turn(item: object, day_key: str, index: int) -> dict | None:
    """Turn a client-supplied record into a stored turn, or None if it must be skipped."""
    if not isinstance(item, dict):
        return None
    if str(item.get("dayKey") or day_key) != day_key:
        return None
    user_text = str(item.get("userText") or "").strip()
    reply_text = str(item.get("reply") or "").strip()
    if not user_text:
        return None
    return _build_synced_turn(item, user_text, reply_text, index, day_key)


def _history_pairs(turns: list[dict]) -> list[dict[str, str]]:
    """Flatten answered, non-rejected turns into alternating user/assistant messages."""
    pairs: list[dict[str, str]] = []
    for t in turns:
        if t.get("reply") and not t.get("rejected") and not t.get("blocked"):
            pairs.append({"role": "user", "content": t["userText"]})
            pairs.append({"role": "assistant", "content": t["reply"]})
    return pairs


def cmd_sync_history(payload: dict) -> dict:
    """Re-hydrate backend ConversationStore from client same-day turns after container restart."""
    day_key = current_day_key(payload.get("dayKey"))
    state = load_state(day_key)
    bot_id = sanitize_bot_id(payload.get("botId", "default"))
    chat_id = str(payload.get("chatId", "123456"))
    storage_key = _storage_chat_key(bot_id, chat_id)
    raw_turns = payload.get("turns")
    if not isinstance(raw_turns, list):
        return {"ok": False, "error": "turns must be a list"}

    same_day_turns: list[dict] = []
    for item in raw_turns:
        turn = _parse_synced_turn(item, day_key, len(same_day_turns))
        if turn is not None:
            same_day_turns.append(turn)

    bounded_turns = same_day_turns[-MAX_DAILY_ROUND_TRIPS:]
    pairs = _history_pairs(bounded_turns)

    state["turns"][storage_key] = bounded_turns
    state["chats"][storage_key] = pairs[-(MAX_DAILY_ROUND_TRIPS * 2) :]
    state["chat_days"][storage_key] = day_key
    save_state(state)
    return {
        "ok": True,
        "botId": bot_id,
        "chatId": chat_id,
        "dayKey": day_key,
        "syncedTurns": len(bounded_turns),
        "historyMessages": len(state["chats"][storage_key]),
    }


async def _daily_quota_passed(
    log: logging.Logger, user_id: int, bot_id: str, config: dict
) -> bool:
    """Charge today's quota for this user and log the outcome."""
    quota_allowed = await check_daily_quota(
        user_id, limit=int(config["DAILY_REQUEST_LIMIT"]), bot_id=bot_id
    )
    await close_redis()
    log.info(
        "Daily quota check (bot=%s) passed=%s (limit=%s)",
        bot_id,
        quota_allowed,
        config["DAILY_REQUEST_LIMIT"],
    )
    return quota_allowed


async def cmd_check_access(payload: dict) -> dict:
    """Fast allowlist + quota gate before running STT on voice uploads."""
    state = load_state()
    bot_id, config = _resolve_bot_config(state, str(payload.get("botId", "default")))
    user_id = int(payload.get("userId", 123456))

    state["req_counter"] += 1
    req_id = str(state["req_counter"])
    log, buf = setup_capture_logger(req_id, [LOG_REDACTION_SAMPLE])

    log.info(
        "Incoming voice upload (bot=%s) from user_id=%s chat_id=%s",
        bot_id,
        MASK,
        MASK,
    )
    allowed_ids = parse_allowed_ids(config["ALLOWED_USER_IDS"])
    if user_id not in allowed_ids:
        log.warning(
            "Rejected unauthorized user_id=%s (allowlist=%s)",
            MASK,
            masked_count(allowed_ids),
        )
        save_state(state)
        return {
            "ok": False,
            "rejected": True,
            "reason": UNAUTHORIZED_REASON,
            "reqId": req_id,
            "logs": log_lines(buf),
        }

    quota_allowed = await _daily_quota_passed(log, user_id, bot_id, config)
    save_state(state)
    return {
        "ok": True,
        "rejected": False,
        "botId": bot_id,
        "reqId": req_id,
        "quotaAllowed": quota_allowed,
        "preLogs": log_lines(buf),
    }


async def cmd_prepare(payload: dict) -> dict:
    """Validate allowlist, handle slash commands, check Redis quota, and load ConversationStore history."""
    state = load_state()
    bot_id, config = _resolve_bot_config(state, str(payload.get("botId", "default")))
    user_id = int(payload.get("userId", 123456))
    chat_id = str(payload.get("chatId", user_id))
    storage_key = _storage_chat_key(bot_id, chat_id)
    text = str(payload.get("text", "")).strip()
    is_voice = bool(payload.get("isVoice", True))
    existing_req_id = payload.get("reqId")
    pre_logs = list(payload.get("preLogs") or [])

    if existing_req_id:
        req_id = str(existing_req_id)
    else:
        state["req_counter"] += 1
        req_id = str(state["req_counter"])

    log, buf = setup_capture_logger(req_id, [LOG_REDACTION_SAMPLE])
    t_start = time.monotonic()

    if not existing_req_id:
        log.info(
            "Incoming web message (bot=%s) from user_id=%s chat_id=%s is_voice=%s",
            bot_id,
            MASK,
            MASK,
            is_voice,
        )

    allowed_ids = parse_allowed_ids(config["ALLOWED_USER_IDS"])
    if user_id not in allowed_ids:
        log.warning(
            "Rejected unauthorized user_id=%s (allowlist=%s)",
            MASK,
            masked_count(allowed_ids),
        )
        save_state(state)
        return {
            "ok": False,
            "rejected": True,
            "handled": True,
            "reason": UNAUTHORIZED_REASON,
            "reqId": req_id,
            "logs": pre_logs + log_lines(buf),
            "elapsedMs": round((time.monotonic() - t_start) * 1000, 1),
        }

    ctx = PrepareContext(
        state, bot_id, config, chat_id, storage_key, req_id, log, buf, pre_logs, t_start
    )
    slash_response = slash_command_response(ctx, text)
    if slash_response is not None:
        return slash_response

    if not text:
        return {"ok": False, "handled": True, "reason": "Empty message."}

    quota_allowed = True
    if not existing_req_id:
        quota_allowed = await _daily_quota_passed(log, user_id, bot_id, config)

    store = load_store_for_chat(state, storage_key)
    history = store.get_history(storage_key)
    log.info(
        "Loaded conversation history (bot=%s) turns=%d (max_turns=%d)",
        bot_id,
        len(history) // 2,
        int(config["CONVERSATION_MAX_TURNS"]),
    )
    save_state(state)

    return {
        "ok": True,
        "handled": False,
        "botId": bot_id,
        "reqId": req_id,
        "history": history,
        "config": config,
        "quotaAllowed": quota_allowed,
        "preLogs": pre_logs + log_lines(buf),
    }


def _record_turn(
    state: dict,
    config: dict,
    turn: dict,
) -> tuple[list, int]:
    """Append the reply to the ConversationStore and the same-day turn log (<= 5 round trips)."""
    storage_key = turn["storage_key"]
    text, reply, req_id = turn["text"], turn["reply"], turn["req_id"]
    stt_ms, llm_ms = turn["stt_ms"], turn["llm_ms"]
    today_key = turn["today_key"]

    effective_max_turns = min(
        MAX_DAILY_ROUND_TRIPS,
        max(1, int(config.get("CONVERSATION_MAX_TURNS", MAX_DAILY_ROUND_TRIPS))),
    )
    store = load_store_for_chat(state, storage_key)
    store.configure(max_turns=effective_max_turns)
    store.append_turn(storage_key, text, reply)
    new_history = store.get_history(storage_key)
    state["chats"][storage_key] = new_history
    state["chat_days"][storage_key] = today_key

    chat_id = turn["chat_id"]
    int_chat_id = int(chat_id) if str(chat_id).isdigit() else 123456
    existing_turns = [
        t
        for t in state["turns"].get(storage_key, [])
        if not t.get("dayKey") or t.get("dayKey") == today_key
    ]
    existing_turns.append(
        {
            "id": f"srv-{req_id}-{int(time.time() * 1000)}",
            "botId": turn["bot_id"],
            "userId": int_chat_id,
            "userText": text[:2000],
            "inputMode": "voice" if stt_ms > 0 else "text",
            "isVoiceReply": turn["is_voice"],
            "reply": reply[:4000],
            "reqId": req_id,
            "sttMs": round(stt_ms, 1),
            "llmMs": round(llm_ms, 1),
            "elapsedMs": round(stt_ms + llm_ms, 1),
            "dayKey": today_key,
            "createdAt": datetime.now(UTC).isoformat(),
        }
    )
    evicted_count = max(0, len(existing_turns) - MAX_DAILY_ROUND_TRIPS)
    state["turns"][storage_key] = existing_turns[-MAX_DAILY_ROUND_TRIPS:]
    return new_history, evicted_count


async def _reply_audio(
    reply: str, config: dict, log: logging.Logger, wants_voice: bool
) -> tuple[list[str], str | None, int, float, float, str | None]:
    """(sentences, audio_b64, audio_bytes, tts_ms, ffmpeg_ms, tts_note) for a reply."""
    if wants_voice and reply:
        return await synthesize_voice(reply, config, log)
    sentences = split_sentences(reply) if reply else []
    return sentences, None, 0, 0.0, 0.0, None


async def cmd_finalize(payload: dict) -> dict:
    """Save AI reply into ConversationStore and run real TTSProvider + ffmpeg concat."""
    state = load_state()
    bot_id, config = _resolve_bot_config(state, str(payload.get("botId", "default")))
    chat_id = str(payload.get("chatId", "123456"))
    storage_key = _storage_chat_key(bot_id, chat_id)
    text = str(payload.get("text", "")).strip()
    reply = str(payload.get("reply", "")).strip()
    req_id = str(payload.get("reqId", "1000"))
    is_voice = bool(payload.get("isVoice", True))
    pre_logs = list(payload.get("preLogs") or [])
    llm_ms = float(payload.get("llmMs") or 0.0)
    stt_ms = float(payload.get("sttMs") or 0.0)

    log, buf = setup_capture_logger(req_id, [LOG_REDACTION_SAMPLE])
    t_start = time.monotonic()

    if stt_ms > 0:
        log.info(
            "Voice STT transcription completed in %.1fms (%d chars)", stt_ms, len(text)
        )
    log.info(
        "LLM reply generated in %.1fms (bot=%s, session token redacted)", llm_ms, bot_id
    )

    # Save turn via real ConversationStore (Issue #26) + Same-Day <= 5 round-trip retention
    today_key = current_day_key(payload.get("dayKey"))
    new_history, evicted_count = _record_turn(
        state,
        config,
        {
            "storage_key": storage_key,
            "chat_id": chat_id,
            "bot_id": bot_id,
            "text": text,
            "reply": reply,
            "req_id": req_id,
            "is_voice": is_voice,
            "stt_ms": stt_ms,
            "llm_ms": llm_ms,
            "today_key": today_key,
        },
    )
    save_state(state)

    wants_voice = is_voice and not bool(payload.get("skipTts", False))
    sentences, audio_b64, audio_bytes, tts_ms, ffmpeg_ms, tts_note = await _reply_audio(
        reply, config, log, wants_voice
    )

    finalize_ms = round((time.monotonic() - t_start) * 1000, 1)
    total_ms = round(stt_ms + llm_ms + finalize_ms, 1)

    return {
        "ok": True,
        "botId": bot_id,
        "reply": reply,
        "reqId": req_id,
        "history": new_history,
        "sentences": sentences,
        "audioBase64": audio_b64,
        "audioMimeType": "audio/mpeg" if audio_b64 else None,
        "audioBytes": audio_bytes,
        "ttsVoice": str(config.get("TTS_VOICE", "zh-TW-HsiaoChenNeural")),
        "sttMs": round(stt_ms, 1),
        "llmMs": round(llm_ms, 1),
        "ttsMs": tts_ms,
        "ffmpegMs": ffmpeg_ms,
        "ttsNote": tts_note,
        "redisFailOpen": True,
        "dayKey": today_key,
        "evictedTurns": evicted_count,
        "logs": pre_logs + log_lines(buf),
        "elapsedMs": total_ms,
    }
