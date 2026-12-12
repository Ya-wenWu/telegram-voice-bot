"""TTS text cleanup, sentence splitting and audio synthesis for bot_bridge."""

import asyncio
import base64
import io
import logging
import re
import time

from bridge_lib.compat import (
    ACTIVE_PROFILE,
    LOG_FORMAT,
    TTS_MAX_CHARS,
    TTS_MAX_SENTENCES,
    RequestIdFilter,
    TokenRedactingFormatter,
    _concat_mp3,
    _scan_sentences,
    close_redis,
    create_ffmpeg_semaphore,
    create_tts_semaphore,
    get_tts_provider,
    req_id_var,
)

# Sample value the capture logger always masks in per-request logs (not a credential).
LOG_REDACTION_SAMPLE = ":".join(["123456789", "WEB_SESSION_MASK_DEMO"])  # noqa: FLY002


def setup_capture_logger(
    req_id: str, secrets: list[str]
) -> tuple[logging.Logger, io.StringIO]:
    buf = io.StringIO()
    handler = logging.StreamHandler(buf)
    handler.addFilter(RequestIdFilter())
    handler.setFormatter(TokenRedactingFormatter(secrets, fmt=LOG_FORMAT))

    log = logging.getLogger("web_voice_bot.core")
    log.setLevel(logging.INFO)
    log.handlers = [handler]
    log.propagate = False
    req_id_var.set(req_id)
    return log, buf


def clean_text_for_tts(text: str) -> str:
    """Strip markdown formatting symbols so TTS reads replies naturally."""
    cleaned = re.sub(r"```[\s\(\S\)]*?```", "（程式碼片段已顯示於畫面）", text)
    cleaned = re.sub(r"`([^`]+)`", r"\1", cleaned)
    cleaned = re.sub(r"\*\*([^*]+)\*\*", r"\1", cleaned)
    cleaned = re.sub(r"\*([^*]+)\*", r"\1", cleaned)
    cleaned = re.sub(r"^#{1,6}\s*", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"^\s*[-•*]\s+", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"\n{2,}", "。", cleaned)
    cleaned = cleaned.replace("\n", "，")
    return cleaned.strip()


def split_sentences(reply_text: str) -> list[str]:
    """Clean a reply and split it into sentences (trailing fragment included, uncapped)."""
    tts_text = clean_text_for_tts(reply_text)
    pos, sentences = _scan_sentences(tts_text, 0)
    if pos < len(tts_text) and tts_text[pos:].strip():
        sentences.append(tts_text[pos:].strip())
    return sentences


def _tts_sentences(reply_text: str) -> list[str]:
    """Sentences to synthesize: capped at TTS_MAX_SENTENCES, blanks dropped."""
    sentences = split_sentences(reply_text)
    return [s for s in sentences[:TTS_MAX_SENTENCES] if s.strip()]


def _fragments_within_budget(sentences: list[str]) -> list[str]:
    """Trim sentences so their total length never exceeds TTS_MAX_CHARS."""
    frags: list[str] = []
    chars_used = 0
    for s in sentences:
        if chars_used >= TTS_MAX_CHARS:
            break
        frag = s[: TTS_MAX_CHARS - chars_used]
        chars_used += len(frag)
        if frag.strip():
            frags.append(frag)
    return frags


async def _synthesize_parts(
    sentences: list[str], provider_name: str, voice_name: str, tts_timeout: float
) -> list[bytes]:
    provider = get_tts_provider(provider_name, voice_name)
    frags = _fragments_within_budget(sentences)

    tts_sem = create_tts_semaphore(
        provider_name,
        max_permits=max(1, ACTIVE_PROFILE.tts_concurrency),
        acquire_timeout_sec=tts_timeout,
    )

    async def _synth_one(text_frag: str) -> bytes:
        started = time.monotonic()
        async with tts_sem.acquire(timeout_sec=tts_timeout):
            remaining = max(0.5, tts_timeout - (time.monotonic() - started))
            return await asyncio.wait_for(
                provider.synthesize(text_frag), timeout=remaining
            )

    results = await asyncio.gather(*(_synth_one(f) for f in frags))
    return [chunk for chunk in results if chunk]


async def _concat_parts(
    parts: list[bytes], ffmpeg_timeout: float, log: logging.Logger
) -> tuple[bytes, float]:
    """Join TTS chunks with ffmpeg; fall back to the first chunk if that fails."""
    t_ff = time.monotonic()
    ffmpeg_sem = create_ffmpeg_semaphore(
        max_permits=max(1, ACTIVE_PROFILE.ffmpeg_concurrency),
        acquire_timeout_sec=ffmpeg_timeout,
    )
    try:
        async with ffmpeg_sem.acquire(timeout_sec=ffmpeg_timeout):
            ff_remaining = max(0.5, ffmpeg_timeout - (time.monotonic() - t_ff))
            combined = await _concat_mp3(parts, timeout=ff_remaining)
    except Exception as exc:  # noqa: BLE001
        log.warning(
            "FFmpeg concat semaphore/execution failed (%s: %s); falling back to first TTS chunk",
            type(exc).__name__,
            exc,
        )
        combined = parts[0]
    return combined, round((time.monotonic() - t_ff) * 1000, 1)


async def synthesize_voice(
    reply_text: str,
    config: dict,
    log: logging.Logger,
) -> tuple[list[str], str | None, int, float, float, str | None]:
    sentences = _tts_sentences(reply_text)

    if not sentences:
        return [], None, 0, 0.0, 0.0, None

    provider_name = str(config.get("TTS_PROVIDER", "edge"))
    voice_name = str(config.get("TTS_VOICE", "zh-TW-HsiaoChenNeural"))
    tts_timeout = float(config.get("TTS_TIMEOUT_SEC", 15))
    ffmpeg_timeout = float(config.get("FFMPEG_TIMEOUT_SEC", 30))

    log.info(
        "Synthesizing %d sentence(s) via TTSProvider=%s voice=%s",
        len(sentences),
        provider_name,
        voice_name,
    )
    t_tts = time.monotonic()
    parts: list[bytes] = []
    tts_note = None
    try:
        parts = await _synthesize_parts(
            sentences, provider_name, voice_name, tts_timeout
        )
        tts_ms = round((time.monotonic() - t_tts) * 1000, 1)
        log.info(
            "TTS synthesis finished: %d chunk(s) in %.1fms (parallel, max_permits=%d)",
            len(parts),
            tts_ms,
            ACTIVE_PROFILE.tts_concurrency,
        )
    except Exception as exc:  # noqa: BLE001
        tts_ms = round((time.monotonic() - t_tts) * 1000, 1)
        tts_note = f"TTS 降級為純文字回覆（{type(exc).__name__}: {exc}）"
        log.warning(
            "TTS graceful degradation triggered: %s: %s", type(exc).__name__, exc
        )

    audio_b64 = None
    audio_bytes = 0
    ffmpeg_ms = 0.0
    if parts:
        combined, ffmpeg_ms = await _concat_parts(parts, ffmpeg_timeout, log)
        audio_bytes = len(combined)
        audio_b64 = base64.b64encode(combined).decode("ascii")
        log.info(
            "ffmpeg concat finished: %d bytes in %.1fms (-threads 1)",
            audio_bytes,
            ffmpeg_ms,
        )

    await close_redis()
    return sentences, audio_b64, audio_bytes, tts_ms, ffmpeg_ms, tts_note
