#!/usr/bin/env python3
"""Bridge script invoking the real telegram-voice-bot Python modules for Web Voice Bot.

Usage: ``python bot_bridge.py <command>`` with a JSON payload on stdin for the commands that
take one; the result is printed to stdout as a single JSON document. The command
implementations live in ``bridge_lib``.
"""

import asyncio
import json
import sys

from bridge_lib.admin_commands import (
    cmd_manage_bots,
    cmd_run_tests,
    cmd_status,
    cmd_update_config,
)
from bridge_lib.chat_commands import (
    cmd_check_access,
    cmd_finalize,
    cmd_history,
    cmd_prepare,
    cmd_sync_history,
)
from bridge_lib.compat import configure_utf8_stdio

configure_utf8_stdio()

# Commands whose JSON payload is read from stdin.
_PAYLOAD_COMMANDS = frozenset(
    {
        "prepare",
        "finalize",
        "check_access",
        "config",
        "history",
        "sync_history",
        "bots",
    }
)

_SYNC_HANDLERS = {
    "bots": cmd_manage_bots,
    "history": cmd_history,
    "sync_history": cmd_sync_history,
    "config": cmd_update_config,
}

_ASYNC_HANDLERS = {
    "check_access": cmd_check_access,
    "prepare": cmd_prepare,
    "finalize": cmd_finalize,
}


def _read_payload(cmd: str) -> dict:
    if cmd not in _PAYLOAD_COMMANDS:
        return {}
    raw_input = sys.stdin.read().strip()
    return json.loads(raw_input) if raw_input else {}


async def _run_command(cmd: str, payload: dict) -> dict:
    if cmd == "status":
        return await cmd_status()
    if cmd == "tests":
        return cmd_run_tests()
    if cmd in _SYNC_HANDLERS:
        return _SYNC_HANDLERS[cmd](payload)
    if cmd in _ASYNC_HANDLERS:
        return await _ASYNC_HANDLERS[cmd](payload)
    return {"ok": False, "error": f"Unknown command: {cmd}"}


async def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Missing command"}))
        sys.exit(1)

    cmd = sys.argv[1]
    payload = _read_payload(cmd)
    result = await _run_command(cmd, payload)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
