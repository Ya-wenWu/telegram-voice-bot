import json
import logging
import re
from pathlib import Path

import httpx

import bot.http_client
from bot.config import (
    ZEN_API_BASE,
    ZEN_API_KEY,
    ZEN_MAX_TOKENS,
    ZEN_MODEL,
    build_system_prompt,
)
from bot.retry import request_with_retry
from bot.tts_provider import get_tts_provider

logger = logging.getLogger(__name__)

MAX_TEXT_LEN = 8000

# Detection rules, normalization character classes and the placeholder come from ONE file that
# the web side (promptGuard.ts) also reads, so both surfaces always agree. Edit that file.
_RULES_PATH = Path(__file__).with_name("injection_rules.json")
_REQUIRED_RULE_KEYS = ("normalize", "rules", "placeholder", "assistant_placeholder")


def _load_shared_rules(path: Path) -> dict:
    """Load the shared rule file. Fail loudly: running without the rules would silently turn
    the injection guard off, so a missing or broken file stops startup with a clear message."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RuntimeError(
            f"Cannot load prompt-injection rules from {path}: {exc}. "
            "The file ships with the bot; restore it. Refusing to start without it."
        ) from exc
    missing = [
        key
        for key in _REQUIRED_RULE_KEYS
        if not isinstance(data, dict) or key not in data
    ]
    if missing:
        raise RuntimeError(
            f"Prompt-injection rules file {path} is missing required keys: {', '.join(missing)}. "
            "Refusing to start without them."
        )
    return data


_SHARED = _load_shared_rules(_RULES_PATH)
_FLAGS = {"i": re.IGNORECASE, "m": re.MULTILINE}

_INVISIBLE_CHARS_RE = re.compile(_SHARED["normalize"]["invisible_chars"])
_CONTROL_CHARS_RE = re.compile(_SHARED["normalize"]["control_chars"])
_INJECTION_RULES = [
    (
        rule["category"],
        re.compile(
            rule["pattern"],
            sum((_FLAGS[f] for f in rule["flags"]), 0),
        ),
    )
    for rule in _SHARED["rules"]
]

# Sent to the model instead of text that looks like a prompt-injection attempt. The raw
# text never reaches the model (neither now nor from stored history on later turns).
_INJECTION_PLACEHOLDER: str = _SHARED["placeholder"]
_ASSISTANT_PLACEHOLDER: str = _SHARED["assistant_placeholder"]


def _as_text(value: object) -> str:
    """History entries come from stores/clients; anything that is not a string counts as empty."""
    return value if isinstance(value, str) else ""


def sanitize_user_text(text: str, max_len: int = MAX_TEXT_LEN) -> str:
    """Strip invisible/control smuggling characters and enforce length cap."""
    cleaned = _INVISIBLE_CHARS_RE.sub("", _as_text(text))
    cleaned = _CONTROL_CHARS_RE.sub("", cleaned).strip()
    return cleaned[:max_len]


def _injection_category(cleaned: str) -> str | None:
    """Category of the first matching rule for already-sanitized text, else None."""
    for category, pattern in _INJECTION_RULES:
        if pattern.search(cleaned):
            return category
    return None


def screen_user_text(text: str) -> str:
    """Sanitize user text; replace it with a neutral placeholder if it looks like an
    injection attempt. This is the single enforcement point for text going to the LLM."""
    cleaned = sanitize_user_text(text)
    category = _injection_category(cleaned)
    if category is not None:
        logger.warning("Prompt-injection-like input filtered (category=%s)", category)
        return _INJECTION_PLACEHOLDER
    return cleaned


INJECTION_BLOCKED_REPLY = "⚠️ 這則訊息看起來是想改變或探取助理的規則，已被安全檢查攔截。請換個方式描述你的需求。"


def is_injection_attempt(text: str) -> bool:
    """True when ``text`` matches a high-confidence injection rule.

    Callers use it to refuse BEFORE any model call (no quota spent, nothing stored), the same
    behaviour as the web path. ``screen_user_text`` remains as defence in depth for history.
    """
    category = _injection_category(sanitize_user_text(text))
    if category is not None:
        logger.warning("Prompt-injection-like input blocked (category=%s)", category)
        return True
    return False


def screen_assistant_text(text: str) -> str:
    """Stored assistant turns come back as history; replace one that looks like an injection
    attempt. Everything that would be sent is inspected (the user-message length cap is not
    applied), so a payload cannot hide past it. Clean text is returned sanitized (invisible
    and control characters removed); the web side does the same after its secret redaction."""
    cleaned = sanitize_user_text(text, max_len=len(_as_text(text)))
    if _injection_category(cleaned) is not None:
        logger.warning("Prompt-injection-like assistant history turn filtered")
        return _ASSISTANT_PLACEHOLDER
    return cleaned


def _endpoint() -> str:
    return f"{ZEN_API_BASE.rstrip('/')}/chat/completions"


def _headers() -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if ZEN_API_KEY:
        headers["Authorization"] = f"Bearer {ZEN_API_KEY}"
    return headers


def _messages(
    text: str,
    history: list[dict[str, str]] | None = None,
) -> list[dict[str, str]]:
    msgs: list[dict[str, str]] = [{"role": "system", "content": build_system_prompt()}]
    for item in history or []:
        role = item.get("role")
        if role == "user":
            # History stores raw user text, so screen it too; otherwise a flagged message
            # would re-enter the request on the next turn.
            msgs.append(
                {"role": "user", "content": screen_user_text(item.get("content", ""))}
            )
        elif role == "assistant":
            msgs.append(
                {
                    "role": "assistant",
                    "content": screen_assistant_text(item.get("content", "")),
                }
            )
        # Any other role (system, tool, missing) is dropped: only user/assistant turns
        # are a trusted shape for stored history. Fresh dicts: extra keys on history
        # entries are never forwarded to the provider.
    msgs.append({"role": "user", "content": screen_user_text(text)})
    return msgs


async def chat(
    chat_id: int,
    text: str,
    *,
    history: list[dict[str, str]] | None = None,
) -> str:
    body: dict[str, object] = {
        "model": ZEN_MODEL,
        "messages": _messages(text, history),
    }
    if ZEN_MAX_TOKENS > 0:
        body["max_tokens"] = ZEN_MAX_TOKENS

    async def _send() -> httpx.Response:
        return await bot.http_client.get_client().post(
            _endpoint(),
            json=body,
            headers=_headers(),
        )

    resp = await request_with_retry(_send, label="LLM request")
    resp.raise_for_status()
    return resp.json()["choices"][0]["message"]["content"]


async def chat_stream(
    chat_id: int,
    text: str,
    *,
    history: list[dict[str, str]] | None = None,
):
    """Stream LLM response token by token via SSE."""
    body: dict[str, object] = {
        "model": ZEN_MODEL,
        "messages": _messages(text, history),
        "stream": True,
    }
    if ZEN_MAX_TOKENS > 0:
        body["max_tokens"] = ZEN_MAX_TOKENS

    client = bot.http_client.get_client()
    async with client.stream(
        "POST",
        _endpoint(),
        json=body,
        headers=_headers(),
    ) as resp:
        resp.raise_for_status()
        async for line in resp.aiter_lines():
            if not line.startswith("data:"):
                continue
            payload = line[5:].lstrip()
            if payload == "[DONE]":
                break
            try:
                chunk = json.loads(payload)
            except json.JSONDecodeError:
                continue
            # Some providers emit a final usage-only chunk with "choices": [].
            choices = chunk.get("choices") or [{}]
            delta = choices[0].get("delta") or {}
            content = delta.get("content")
            if content:
                yield content


async def tts(text: str) -> bytes:
    """Synthesize speech via the configured TTSProvider."""
    return await get_tts_provider().synthesize(text)
