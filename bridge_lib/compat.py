"""Environment path resolution, sys.path bootstrap, and bare-Python compatibility layer."""

import logging
import os
import sys
import tempfile
from pathlib import Path

logger = logging.getLogger(__name__)


def configure_utf8_stdio() -> None:
    """Ensure UTF-8 stdio on Windows to prevent cp950/gbk Unicode errors over Node pipes."""
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except (AttributeError, OSError):
                logger.debug(
                    "Failed to reconfigure stdio stream encoding", exc_info=True
                )


def resolve_bot_repo() -> Path:
    env_dir = os.environ.get("BOT_REPO_DIR")
    if env_dir:
        return Path(env_dir)
    local_dir = Path(__file__).resolve().parent.parent / "telegram-voice-bot"
    if local_dir.is_dir():
        return local_dir
    return Path("/tmp/telegram-voice-bot")  # nosec B108 - last-resort path, only used if no repo dir is found


def resolve_state_file() -> Path:
    """Resolve a crash/restart-durable state file outside the workspace directory."""
    explicit = os.environ.get("BOT_STATE_FILE", "").strip()
    if explicit:
        return Path(explicit).expanduser()

    candidates: list[Path] = []
    if sys.platform.startswith("win"):
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            candidates.append(
                Path(local_app_data) / "web-voice-bot" / "live-state.json"
            )
    else:
        xdg_state = os.environ.get("XDG_STATE_HOME")
        if xdg_state:
            candidates.append(Path(xdg_state) / "web-voice-bot" / "live-state.json")
        candidates.append(
            Path.home() / ".local" / "state" / "web-voice-bot" / "live-state.json"
        )

    candidates.append(
        Path(tempfile.gettempdir()) / "telegram-voice-bot-live-state.json"
    )

    for candidate in candidates:
        try:
            candidate.parent.mkdir(parents=True, exist_ok=True)
            if os.access(candidate.parent, os.W_OK):
                return candidate
        except OSError:
            continue
    return Path(tempfile.gettempdir()) / "telegram-voice-bot-live-state.json"


BOT_REPO = resolve_bot_repo()
STATE_FILE = resolve_state_file()
MAX_DAILY_ROUND_TRIPS = 5
STATE_SCHEMA_VERSION = 2

if str(BOT_REPO) not in sys.path:
    sys.path.insert(0, str(BOT_REPO))

from bot.logging_context import (  # noqa: F401  # pylint: disable=unused-import
    RequestIdFilter,
    req_id_var,
)
from bot.memory import ConversationStore  # noqa: F401  # pylint: disable=unused-import
from bot.redis_client import (  # noqa: F401  # pylint: disable=unused-import
    check_daily_quota,
    close_redis,
    create_ffmpeg_semaphore,
    create_tts_semaphore,
)
from bot.resource_profile import resolve_deployment_profile

try:
    from bot.tts_provider import get_tts_provider  # pylint: disable=unused-import
except ImportError:  # pragma: no cover - bare Python fallback

    def get_tts_provider(provider_name: str, voice_name: str):  # type: ignore[misc]
        raise RuntimeError(
            f"TTS provider '{provider_name}' ({voice_name}) requires /opt/bot-venv packages (edge-tts/httpx)"
        )


try:
    from bot.worker import (  # pylint: disable=unused-import
        TTS_MAX_CHARS,
        TTS_MAX_SENTENCES,
        _concat_mp3,
        _scan_sentences,
    )
except ImportError:  # pragma: no cover - bare Python fallback
    TTS_MAX_CHARS = 1500
    TTS_MAX_SENTENCES = 40
    _FALLBACK_SENTENCE_ENDS = frozenset("。！？；.!?\n")

    def _scan_sentences(text: str, start: int = 0) -> tuple[int, list[str]]:  # type: ignore[misc]
        sentences: list[str] = []
        pos = start
        for idx in range(start, len(text)):
            if text[idx] in _FALLBACK_SENTENCE_ENDS:
                seg = text[pos : idx + 1].strip()
                if seg and any(
                    ch.isalnum() or "\u4e00" <= ch <= "\u9fff" for ch in seg
                ):
                    sentences.append(seg)
                pos = idx + 1
        return pos, sentences

    async def _concat_mp3(parts: list[bytes], timeout: float = 30.0) -> bytes:  # type: ignore[misc]
        if len(parts) == 1:
            return parts[0]
        return b"".join(parts)


try:
    from main import (  # pylint: disable=unused-import
        LOG_FORMAT,
        TokenRedactingFormatter,
    )
except ImportError:  # pragma: no cover - bare Python fallback
    LOG_FORMAT = "%(asctime)s [%(levelname)s] [req=%(req_id)s] %(name)s: %(message)s"

    class TokenRedactingFormatter(logging.Formatter):  # type: ignore[no-redef]
        def __init__(self, secrets: list[str], fmt: str = LOG_FORMAT) -> None:
            super().__init__(fmt)
            self._secrets = [s for s in secrets if s]

        def format(self, record: logging.LogRecord) -> str:
            rendered = super().format(record)
            for secret in self._secrets:
                rendered = rendered.replace(secret, "[REDACTED]")
            return rendered


for _handler in logging.getLogger().handlers:
    if isinstance(_handler, logging.StreamHandler):
        _handler.setStream(sys.stderr)

ACTIVE_PROFILE = resolve_deployment_profile()

# The web console's allowlist starts from the operator's own ALLOWED_USER_IDS env value and is
# empty (deny-all) when unset. It must never default to a guessable id.
# (.env is already loaded into os.environ by the bot.* imports above; bad entries are dropped.)
ENV_ALLOWED_USER_IDS = ",".join(
    part.strip()
    for part in os.environ.get("ALLOWED_USER_IDS", "").split(",")
    if part.strip().isdigit()
)
# Former built-in default; a saved state that still holds exactly this was never configured.
LEGACY_DEFAULT_ALLOWLIST = "123456"

DEFAULT_CONFIG: dict[str, str | int] = {
    "ALLOWED_USER_IDS": ENV_ALLOWED_USER_IDS,
    "TTS_PROVIDER": "edge",
    "TTS_VOICE": "zh-TW-HsiaoChenNeural",
    "BOT_WORKERS": ACTIVE_PROFILE.bot_workers,
    "CONCURRENT_UPDATES": ACTIVE_PROFILE.concurrent_updates,
    "BOT_QUEUE_MAXSIZE": ACTIVE_PROFILE.bot_queue_maxsize,
    "CONVERSATION_MAX_TURNS": MAX_DAILY_ROUND_TRIPS,
    "DAILY_REQUEST_LIMIT": 50,
    "TTS_TIMEOUT_SEC": 15,
    "FFMPEG_TIMEOUT_SEC": 30,
    "ZEN_MAX_TOKENS": 1024,
}

DEFAULT_BOT_ENTRY: dict[str, str | int | bool] = {
    "botId": "default",
    "name": "主語音助手",
    "ttsVoice": "zh-TW-HsiaoChenNeural",
    "weight": 1,
    "enabled": True,
}
