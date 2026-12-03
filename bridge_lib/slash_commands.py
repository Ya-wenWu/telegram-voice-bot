"""Built-in slash commands (/reset, /start, /help, /status) for the prepare step."""

import io
import logging
import time
from dataclasses import dataclass

from bridge_lib.botstate import parse_allowed_ids, save_state
from bridge_lib.compat import ACTIVE_PROFILE
from bridge_lib.masking import MASK, masked_count


def log_lines(buf: io.StringIO) -> list[str]:
    return buf.getvalue().strip().splitlines()


@dataclass
class PrepareContext:
    """Everything the built-in slash commands need to answer a prepare request."""

    state: dict
    bot_id: str
    config: dict
    chat_id: str
    storage_key: str
    req_id: str
    log: logging.Logger
    buf: io.StringIO
    pre_logs: list[str]
    t_start: float


_START_REPLY = (
    "歡迎使用 Web Voice Bot！\n"
    "已完整取代 Telegram 介面，不需 BotFather Token 即可直接在網頁中使用：\n"
    "• 直接輸入文字提問，或點擊麥克風按鈕說話\n"
    "• 內建多輪對話記憶（Issue #26）與即時語音合成回覆（Edge-TTS + ffmpeg）\n"
    "• 輸入 /help 查看全部指令，或輸入 /reset 清空記憶"
)

_HELP_REPLY = (
    "可用指令清單：\n"
    "• /start — 顯示歡迎與系統簡介\n"
    "• /help — 查看指令說明\n"
    "• /status — 檢查目前的 TTS 引擎、記憶輪數與設定\n"
    "• /reset — 清除目前的對話記憶（ConversationStore）\n\n"
    "提示：你也可以點擊右側 Dynamic Config 即時切換語音聲線或測試 TTS 降級保護。"
)


def _status_reply(ctx: PrepareContext, turns_count: int) -> str:
    config = ctx.config
    return (
        f"Web Voice Bot ({ctx.bot_id}) 運行中：\n"
        f"• 部署模式：{ACTIVE_PROFILE.tier}（可用 RAM {ACTIVE_PROFILE.resources.effective_available_ram_mb} MB，上限 {ACTIVE_PROFILE.max_bots} 個 Bot）\n"
        f"• TTS 引擎：{config['TTS_PROVIDER']}（{config['TTS_VOICE']}）\n"
        f"• 對話記憶：目前 {turns_count} / {config['CONVERSATION_MAX_TURNS']} 輪\n"
        f"• 白名單：{masked_count(parse_allowed_ids(config['ALLOWED_USER_IDS']))}\n"
        f"• 每日配額上限：{config['DAILY_REQUEST_LIMIT']} 次（Redis fail-open 保護已啟用）"
    )


def _handled_response(ctx: PrepareContext, reply: str, history: list) -> dict:
    """Response for a slash command that was fully answered without calling the LLM."""
    return {
        "ok": True,
        "handled": True,
        "botId": ctx.bot_id,
        "reply": reply,
        "reqId": ctx.req_id,
        "history": history,
        "sentences": [],
        "audioBase64": None,
        "audioBytes": 0,
        "ttsMs": 0,
        "ffmpegMs": 0,
        "logs": ctx.pre_logs + log_lines(ctx.buf),
        "elapsedMs": round((time.monotonic() - ctx.t_start) * 1000, 1),
    }


def _handle_reset(ctx: PrepareContext) -> dict:
    ctx.state["chats"].pop(ctx.storage_key, None)
    ctx.state["turns"].pop(ctx.storage_key, None)
    ctx.state["chat_days"].pop(ctx.storage_key, None)
    save_state(ctx.state)
    ctx.log.info("Cleared conversation memory for bot=%s chat_id=%s", ctx.bot_id, MASK)
    return _handled_response(
        ctx, "已清除目前的對話記憶，我們可以重新開始新的話題！", []
    )


def _handle_static_command(ctx: PrepareContext, name: str, reply: str) -> dict:
    ctx.log.info("Executed /%s command for bot=%s chat_id=%s", name, ctx.bot_id, MASK)
    save_state(ctx.state)
    return _handled_response(ctx, reply, ctx.state["chats"].get(ctx.storage_key, []))


def _handle_status(ctx: PrepareContext) -> dict:
    turns_count = len(ctx.state["chats"].get(ctx.storage_key, [])) // 2
    ctx.log.info(
        "Executed /status command for bot=%s chat_id=%s (turns=%d)",
        ctx.bot_id,
        MASK,
        turns_count,
    )
    save_state(ctx.state)
    return _handled_response(
        ctx,
        _status_reply(ctx, turns_count),
        ctx.state["chats"].get(ctx.storage_key, []),
    )


def slash_command_response(ctx: PrepareContext, text: str) -> dict | None:
    """Built-in bot commands (replacing Telegram Bot commands); None if text is not one."""
    if text == "/reset":
        return _handle_reset(ctx)
    if text == "/start":
        return _handle_static_command(ctx, "start", _START_REPLY)
    if text == "/help":
        return _handle_static_command(ctx, "help", _HELP_REPLY)
    if text == "/status":
        return _handle_status(ctx)
    return None
