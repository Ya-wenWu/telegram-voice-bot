import asyncio
import logging
import time
from dataclasses import dataclass
from typing import Any, NamedTuple

from telegram import Update
from telegram.ext import ContextTypes

from bot.bot_guard import default_bot_guard
from bot.config import ALLOWED_USER_IDS, MAX_VOICE_BYTES
from bot.logging_context import req_id_var
from bot.observability import start_span
from bot.redis_client import check_daily_quota, refund_daily_quota
from bot.worker import Task, WorkerPool

logger = logging.getLogger(__name__)
bot_guard = default_bot_guard

worker_pool: WorkerPool | None = None


# Default-deny: an empty allowlist means nobody is allowed.
def _is_allowed(user_id: int) -> bool:
    return user_id in ALLOWED_USER_IDS


# Per-user rate limiting / input size guards
MAX_TEXT_LEN = 4000
MIN_REQUEST_INTERVAL_SEC = 2.0
_last_request: dict[int, float] = {}


def _rate_limited(user_id: int) -> bool:
    now = time.monotonic()
    last = _last_request.get(user_id, 0.0)
    if now - last < MIN_REQUEST_INTERVAL_SEC:
        return True
    _last_request[user_id] = now
    return False


def _set_request_id(update: Update) -> str:
    update_id = getattr(update, "update_id", None)
    req_id = str(update_id) if isinstance(update_id, int) else "-"
    req_id_var.set(req_id)
    return req_id


def _pool_has_space(pool: WorkerPool) -> bool:
    """Return True when the worker pool is accepting tasks and below maxsize."""
    accepting = getattr(pool, "_accepting", True)
    if accepting is False:
        return False
    q = getattr(pool, "_queue", None)
    if q is not None:
        maxsize = getattr(q, "maxsize", None)
        qsize_fn = getattr(q, "qsize", None)
        if isinstance(maxsize, int) and maxsize > 0 and callable(qsize_fn):
            current = qsize_fn()
            if isinstance(current, int) and current >= maxsize:
                return False
    return True


def _voice_fingerprint(voice: Any | None) -> str | None:
    if voice is None:
        return None
    unique_id = getattr(voice, "file_unique_id", None)
    if isinstance(unique_id, str) and unique_id.strip():
        return unique_id.strip()
    file_size = getattr(voice, "file_size", None)
    duration = getattr(voice, "duration", None)
    if file_size is not None:
        return f"size:{file_size}:dur:{duration or 0}"
    return None


_BOT_BLOCKED_MSG = "系統已攔截自動化機器人帳號的存取請求。"
_BLOCKED_MSG = "偵測到異常機器人行為，請求已被攔截。"
_BUSY_MSG = "⚠️ 系統忙碌，請稍後再試"
_QUEUE_FULL_MSG = "⚠️ 系統目前排隊請求過多，請稍後再試"
_QUOTA_MSG = "今日額度已用完，請明天再試。"
_WELCOME_MSG = (
    "Send me a voice or text message and I'll reply! Use /reset to clear memory."
)


def _is_bot_account(user: Any | None) -> bool:
    return user is not None and getattr(user, "is_bot", False) is True


@dataclass(frozen=True)
class _BotContext:
    """What differs between the legacy single-bot handlers and a MultiBot-bound bot."""

    bot_id: str = "default"
    bound: bool = False  # False: module-level legacy handlers (global allowlist/quota)
    allowlist: frozenset[int] | None = None  # None: use the global ``_is_allowed``
    weight: int = 1
    daily_limit: int | None = None
    tts_voice: str | None = None

    @property
    def tag(self) -> str:
        """Log suffix that identifies the bot for bound handlers only."""
        return f" (bot={self.bot_id})" if self.bound else ""

    def allows(self, user_id: int) -> bool:
        if self.allowlist is None:
            return _is_allowed(user_id)
        return user_id in self.allowlist

    def rate_limited(self, user_id: int) -> bool:
        if self.bound:
            return _rate_limited_for_bot(self.bot_id, user_id)
        return _rate_limited(user_id)

    def span_attrs(self, **attrs: Any) -> dict[str, Any]:
        return {"bot_id": self.bot_id, **attrs} if self.bound else dict(attrs)

    def task_extras(self) -> dict[str, Any]:
        if not self.bound:
            return {}
        return {
            "bot_id": self.bot_id,
            "bot_weight": self.weight,
            "tts_voice": self.tts_voice,
        }

    def clear_memory(self, pool: WorkerPool, chat_id: int) -> None:
        if self.bound:
            pool.clear_memory(chat_id, bot_id=self.bot_id)
        else:
            pool.clear_memory(chat_id)

    async def check_quota(self, user_id: int) -> bool:
        if not self.bound:
            return await check_daily_quota(user_id)
        if self.daily_limit is not None:
            return await check_daily_quota(
                user_id, limit=self.daily_limit, bot_id=self.bot_id
            )
        return await check_daily_quota(user_id, bot_id=self.bot_id)

    async def refund_quota(self, user_id: int) -> None:
        if not self.bound:
            await refund_daily_quota(user_id)
        elif self.daily_limit is not None:
            await refund_daily_quota(
                user_id, limit=self.daily_limit, bot_id=self.bot_id
            )
        else:
            await refund_daily_quota(user_id, bot_id=self.bot_id)


class _Admitted(NamedTuple):
    chat_id: int
    message_id: int
    pool: WorkerPool


class _Request(NamedTuple):
    """Per-request facts that every enqueue needs."""

    user_id: int
    started_at: float
    req_id: str
    root_span: Any


class _BotHandlers:
    """Single implementation of the Telegram handlers, parametrised by ``_BotContext``.

    Module globals (``worker_pool``, ``bot_guard``, ``check_daily_quota`` ...) are looked up
    at call time so tests and ``main.py`` can still replace them.
    """

    def __init__(self, ctx: _BotContext) -> None:
        self.ctx = ctx

    # -- authorization -----------------------------------------------------

    def _authorized_user_id(self, user: Any | None) -> int | None:
        """Return the user id when allowlisted; record the probe and return None otherwise."""
        user_id = user.id if user else None
        if user_id is None or not self.ctx.allows(user_id):
            if isinstance(user_id, int):
                bot_guard.record_unauthorized_hit(self.ctx.bot_id, user_id)
            return None
        return user_id

    def check_auth(
        self,
        update: Update,
        *,
        text: str = "",
        voice_fingerprint: str | None = None,
    ) -> tuple[int | None, str | None]:
        """Shared anti-bot, authorization, and throttling guard.

        Returns (user_id, None) when allowed, or (None, reason) when the request
        should be rejected. Callers are responsible for sending rejection replies.
        """
        user = update.effective_user
        if _is_bot_account(user):
            verdict = bot_guard.evaluate_update(update, bot_id=self.ctx.bot_id)
            return None, verdict.message or _BOT_BLOCKED_MSG

        user_id = self._authorized_user_id(user)
        if user_id is None:
            return None, "Unauthorized."

        verdict = bot_guard.evaluate_update(
            update,
            bot_id=self.ctx.bot_id,
            text=text,
            voice_fingerprint=voice_fingerprint,
        )
        if not verdict.allowed:
            return None, verdict.message or _BLOCKED_MSG
        if self.ctx.rate_limited(user_id):
            return None, "Too many requests, please wait."
        return user_id, None

    # -- simple commands ---------------------------------------------------

    async def start(self, update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
        _set_request_id(update)
        user_id, reason = self.check_auth(update)
        if user_id is None:
            await _reply(update, reason or "Unauthorized.")
            return
        await _reply(update, _WELCOME_MSG)

    async def reset_memory(
        self, update: Update, context: ContextTypes.DEFAULT_TYPE
    ) -> None:
        """Clear multi-turn conversation history for the current chat (Issue #26)."""
        _set_request_id(update)
        user_id, reason = self.check_auth(update)
        if user_id is None:
            await _reply(update, reason or "Unauthorized.")
            return
        chat_id = _get_chat_id(update)
        if chat_id is not None and worker_pool is not None:
            self.ctx.clear_memory(worker_pool, chat_id)
        await _reply(update, "已清除目前的對話記憶。")

    async def verify_human(
        self, update: Update, context: ContextTypes.DEFAULT_TYPE
    ) -> None:
        """Handle /verify <answer> human-verification challenges issued by BotGuard."""
        _set_request_id(update)
        user = update.effective_user
        if _is_bot_account(user):
            await _reply(update, _BOT_BLOCKED_MSG)
            return
        user_id = user.id if user else None
        if user_id is None or not self.ctx.allows(user_id):
            await _reply(update, "Unauthorized.")
            return
        _ok, msg = bot_guard.verify_challenge(
            self.ctx.bot_id, user_id, _get_text(update)
        )
        await _reply(update, msg)

    # -- queued work -------------------------------------------------------

    async def _admit(self, update: Update, kind: str, user_id: int) -> _Admitted | None:
        """Common pre-enqueue gates; replies to the user and returns None when refused."""
        chat_id = _get_chat_id(update)
        message_id = _get_message_id(update)
        pool = worker_pool
        if chat_id is None or message_id is None or pool is None:
            logger.warning(
                "Cannot enqueue %s task%s: missing chat_id/message_id/worker_pool",
                kind,
                self.ctx.tag,
            )
            await _reply(update, _BUSY_MSG)
            return None

        if not _pool_has_space(pool):
            self._log_queue_full(kind, chat_id)
            await _reply(update, _QUEUE_FULL_MSG)
            return None

        if not await self.ctx.check_quota(user_id):
            await _reply(update, _QUOTA_MSG)
            return None
        return _Admitted(chat_id, message_id, pool)

    def _log_queue_full(self, kind: str, chat_id: int) -> None:
        logger.warning(
            "Worker queue full%s; rejecting %s request for chat %d",
            self.ctx.tag,
            kind,
            chat_id,
        )

    async def _enqueue(
        self,
        admitted: _Admitted,
        context: ContextTypes.DEFAULT_TYPE,
        request: _Request,
        *,
        is_voice: bool,
        **task_fields: Any,
    ) -> bool:
        """Enqueue a Task; on a full queue refund the quota and return False."""
        kind = "voice" if is_voice else "text"
        if is_voice:  # text tasks keep Task's default (False), as before
            task_fields["is_voice"] = True
        try:
            with start_span(
                "queue.enqueue",
                attributes=self.ctx.span_attrs(
                    chat_id=admitted.chat_id, is_voice=is_voice
                ),
            ) as queue_span:
                await admitted.pool.enqueue(
                    Task(
                        chat_id=admitted.chat_id,
                        reply_to_message_id=admitted.message_id,
                        bot=context.bot,
                        req_id=request.req_id,
                        created_at=request.started_at,
                        trace_id=request.root_span.trace_id,
                        parent_span_id=queue_span.span_id,
                        user_id=request.user_id,
                        **task_fields,
                        **self.ctx.task_extras(),
                    )
                )
        except asyncio.QueueFull:
            await self.ctx.refund_quota(request.user_id)
            self._log_queue_full(kind, admitted.chat_id)
            return False
        return True

    async def _answer_pending_challenge(self, update: Update, text: str) -> bool:
        """If the sender owes a human-verification answer, treat this text as the answer."""
        user = update.effective_user
        if (
            user is None
            or getattr(user, "is_bot", False) is True
            or not isinstance(getattr(user, "id", None), int)
            or not self.ctx.allows(user.id)
            or not bot_guard.has_pending_challenge(self.ctx.bot_id, user.id)
        ):
            return False
        _ok, msg = bot_guard.verify_challenge(self.ctx.bot_id, user.id, text)
        await _reply(update, msg)
        return True

    async def handle_text(
        self, update: Update, context: ContextTypes.DEFAULT_TYPE
    ) -> None:
        started_at = time.monotonic()
        req_id = _set_request_id(update)
        with start_span(
            "handler.handle_text", attributes=self.ctx.span_attrs(req_id=req_id)
        ) as root_span:
            text = _get_text(update)
            if await self._answer_pending_challenge(update, text):
                return

            user_id, reason = self.check_auth(update, text=text)
            if user_id is None:
                await _reply(update, reason or "Unauthorized.")
                return

            if len(text) > MAX_TEXT_LEN:
                await _reply(update, "Message too long.")
                return

            admitted = await self._admit(update, "text", user_id)
            if admitted is None:
                return
            queued = await self._enqueue(
                admitted,
                context,
                _Request(user_id, started_at, req_id, root_span),
                is_voice=False,
                text=text,
            )
            if not queued:
                await _reply(update, _QUEUE_FULL_MSG)

    async def handle_voice(
        self, update: Update, context: ContextTypes.DEFAULT_TYPE
    ) -> None:
        """Validate voice request and offload download + STT into WorkerPool.

        Moving voice download and transcription into WorkerPool prevents
        Head-of-Line Blocking on the polling loop when CONCURRENT_UPDATES=1.
        """
        started_at = time.monotonic()
        req_id = _set_request_id(update)
        with start_span(
            "handler.handle_voice", attributes=self.ctx.span_attrs(req_id=req_id)
        ) as root_span:
            voice = _get_voice(update)
            user_id, reason = self.check_auth(
                update, voice_fingerprint=_voice_fingerprint(voice)
            )
            if user_id is None:
                await _reply(update, reason or "Unauthorized.")
                return

            voice_error = _check_voice_file(voice)
            if voice_error:
                await _reply(update, voice_error)
                return

            admitted = await self._admit(update, "voice", user_id)
            if admitted is None:
                return

            msg = await _reply(update, "⏳ Transcribing...")
            queued = await self._enqueue(
                admitted,
                context,
                _Request(user_id, started_at, req_id, root_span),
                is_voice=True,
                text="",
                voice=voice,
                status_message=msg,
            )
            if not queued:
                await _edit_or_ignore(msg, _QUEUE_FULL_MSG)


_DEFAULT_HANDLERS = _BotHandlers(_BotContext())


def _check_auth_and_throttle(
    update: Update,
    *,
    text: str = "",
    voice_fingerprint: str | None = None,
) -> tuple[int | None, str | None]:
    """Auth/throttle guard of the legacy single-bot handlers (kept for callers and tests)."""
    return _DEFAULT_HANDLERS.check_auth(
        update, text=text, voice_fingerprint=voice_fingerprint
    )


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await _DEFAULT_HANDLERS.start(update, context)


async def reset_memory(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    """Clear multi-turn conversation history for the current chat (Issue #26)."""
    await _DEFAULT_HANDLERS.reset_memory(update, context)


async def verify_human(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    """Handle /verify <answer> human-verification challenges issued by BotGuard."""
    await _DEFAULT_HANDLERS.verify_human(update, context)


async def handle_text(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    await _DEFAULT_HANDLERS.handle_text(update, context)


async def handle_voice(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    """Validate voice request and offload download + STT into WorkerPool."""
    await _DEFAULT_HANDLERS.handle_voice(update, context)


def _get_chat_id(update: Update) -> int | None:
    """Safely extract chat ID from update."""
    return update.effective_chat.id if update.effective_chat else None


def _get_message_id(update: Update) -> int | None:
    """Safely extract message ID from update."""
    return update.message.message_id if update.message else None


def _get_text(update: Update) -> str:
    """Safely extract text from update message."""
    return update.message.text or "" if update.message else ""


def _get_voice(update: Update) -> Any | None:
    """Safely extract voice from update message."""
    return update.message.voice if update.message else None


async def _reply(update: Update, text: str):
    """Safely send a reply message and return the sent message object."""
    if update.message:
        return await update.message.reply_text(text)
    return None


async def _edit_or_ignore(msg: Any, text: str) -> None:
    """Safely edit a status message if it exists."""
    if msg:
        try:
            await msg.edit_text(text)
        except Exception:
            logger.debug("Failed to edit status message", exc_info=True)


def _check_voice_file(voice: Any | None) -> str | None:
    """Validate voice attachment existence and file size."""
    if voice is None:
        return "❌ 無法取得語音檔案"
    if not voice.file_size or voice.file_size > MAX_VOICE_BYTES:
        return "Voice file too large or unknown size."
    return None


_last_request_by_bot: dict[tuple[str, int], float] = {}


def _rate_limited_for_bot(bot_id: str, user_id: int) -> bool:
    if bot_id == "default":
        return _rate_limited(user_id)
    now = time.monotonic()
    key = (bot_id, user_id)
    last = _last_request_by_bot.get(key, 0.0)
    if now - last < MIN_REQUEST_INTERVAL_SEC:
        return True
    _last_request_by_bot[key] = now
    return False


def create_bound_handlers(
    *,
    bot_id: str = "default",
    bot_weight: int = 1,
    allowed_user_ids: tuple[int, ...] | set[int] | None = None,
    daily_request_limit: int | None = None,
    tts_voice: str | None = None,
) -> dict[str, Any]:
    """Return PTB handler coroutines bound to a specific ``bot_id`` for MultiBotManager.

    Shares the global ``worker_pool`` while isolating allowlists, per-bot throttling,
    Redis daily quotas, and conversation memory namespaces.
    """
    effective_allowlist = (
        frozenset(allowed_user_ids)
        if allowed_user_ids is not None
        else frozenset(ALLOWED_USER_IDS)
    )
    handlers = _BotHandlers(
        _BotContext(
            bot_id=bot_id,
            bound=True,
            allowlist=effective_allowlist,
            weight=max(1, int(bot_weight or 1)),
            daily_limit=daily_request_limit,
            tts_voice=tts_voice,
        )
    )
    return {
        "start": handlers.start,
        "reset_memory": handlers.reset_memory,
        "verify_human": handlers.verify_human,
        "handle_text": handlers.handle_text,
        "handle_voice": handlers.handle_voice,
    }
