"""Masking for sensitive values that appear in output (replies, API responses, log lines).

Every sensitive value is replaced by the same fixed mask, so nothing about its content, prefix
or length leaks. Use this instead of formatting the value into a message.

Sensitive here: the allowlist (ALLOWED_USER_IDS) and the user/chat identifiers that appear in
log lines returned to the web client. Credentials are redacted separately by the log formatter.
The admin-only config view keeps the real allowlist because an admin must be able to edit it.
"""

from collections.abc import Collection

MASK = "****"


def masked_count(items: Collection[object]) -> str:
    """Describe a collection of sensitive values without showing any of them."""
    return f"{MASK}（共 {len(items)} 個）"
