"""Operator-facing bridge commands: status, bot management, config and self-tests."""

import asyncio
import logging
import os
import shutil
import subprocess  # nosec B404 - only fixed-argv git/python calls, shell=False
import sys
import time
from pathlib import Path

from bridge_lib.botstate import (
    load_state,
    parse_allowed_ids,
    sanitize_bot_id,
    save_state,
)
from bridge_lib.compat import (
    ACTIVE_PROFILE,
    BOT_REPO,
    DEFAULT_CONFIG,
    check_daily_quota,
    close_redis,
)
from bridge_lib.masking import MASK, masked_count

logger = logging.getLogger(__name__)


def public_config(cfg: dict) -> dict:
    """Config safe to return to the browser: the allowlist is shown only as a masked count."""
    safe = dict(cfg)
    safe["ALLOWED_USER_IDS"] = masked_count(
        parse_allowed_ids(str(cfg.get("ALLOWED_USER_IDS", "")))
    )
    return safe


def _read_git_status_sync() -> tuple[str, str, list[str]]:
    git_branch = subprocess.check_output(  # nosec B603 B607 - fixed argv, no user input
        ["git", "-C", str(BOT_REPO), "rev-parse", "--abbrev-ref", "HEAD"],
        text=True,
        encoding="utf-8",
        errors="replace",
        stderr=subprocess.DEVNULL,
    ).strip()
    git_commit = subprocess.check_output(  # nosec B603 B607 - fixed argv, no user input
        ["git", "-C", str(BOT_REPO), "rev-parse", "--short", "HEAD"],
        text=True,
        encoding="utf-8",
        errors="replace",
        stderr=subprocess.DEVNULL,
    ).strip()
    git_log = (
        subprocess.check_output(  # nosec B603 B607 - fixed argv, no user input
            ["git", "-C", str(BOT_REPO), "log", "main..HEAD", "--oneline"],
            text=True,
            encoding="utf-8",
            errors="replace",
            stderr=subprocess.DEVNULL,
        )
        .strip()
        .splitlines()
    )
    return git_branch, git_commit, git_log


async def cmd_status() -> dict:
    state = load_state()
    git_branch = "packaged-local"
    git_commit = "ready"
    git_log: list[str] = []
    if (BOT_REPO / ".git").exists():
        try:
            git_branch, git_commit, git_log = await asyncio.to_thread(
                _read_git_status_sync
            )
        except Exception:
            logger.debug("Failed to read git metadata from %s", BOT_REPO, exc_info=True)

    t0 = time.monotonic()
    quota_ok = await check_daily_quota(
        12345, limit=int(state["config"]["DAILY_REQUEST_LIMIT"])
    )
    redis_ms = round((time.monotonic() - t0) * 1000, 1)
    await close_redis()

    total_msgs = sum(len(msgs) for msgs in state["chats"].values())
    return {
        "hostOs": "windows" if sys.platform.startswith("win") else "linux",
        "pythonVersion": sys.version.split()[0],
        "ffmpegAvailable": shutil.which("ffmpeg") is not None,
        "ffprobeAvailable": shutil.which("ffprobe") is not None,
        "redisFailOpenOk": quota_ok,
        "redisCheckMs": redis_ms,
        "gitBranch": git_branch,
        "gitCommit": git_commit,
        "commitsAhead": git_log,
        "config": public_config(state["config"]),
        "deploymentProfile": ACTIVE_PROFILE.to_dict(),
        "activeBots": state["bots"],
        "memoryStats": {
            "activeChats": len(state["chats"]),
            "totalMessages": total_msgs,
            "maxTurns": int(state["config"]["CONVERSATION_MAX_TURNS"]),
        },
    }


def _bots_list(bots: list[dict]) -> dict:
    return {
        "ok": True,
        "deploymentProfile": ACTIVE_PROFILE.to_dict(),
        "activeBots": bots,
    }


def _bots_add(state: dict, payload: dict, bots: list[dict]) -> dict:
    if (
        ACTIVE_PROFILE.mode == "constrained_1c1g"
        or len(bots) >= ACTIVE_PROFILE.max_bots
    ):
        return {
            "ok": False,
            "error": (
                f"目前為 {ACTIVE_PROFILE.tier}（有效可用記憶體 {ACTIVE_PROFILE.resources.effective_available_ram_mb} MB），"
                f"最多僅允許 {ACTIVE_PROFILE.max_bots} 個 Bot，無法再新增更多 Bot。"
            ),
            "deploymentProfile": ACTIVE_PROFILE.to_dict(),
            "activeBots": bots,
        }
    raw_id = str(payload.get("botId") or f"bot-{len(bots) + 1}")
    bid = sanitize_bot_id(raw_id)
    if any(b["botId"] == bid for b in bots):
        bid = f"{bid}-{len(bots) + 1}"
    name = str(payload.get("name") or f"語音助手 {len(bots) + 1}").strip()[:48]
    voice = str(payload.get("ttsVoice") or state["config"]["TTS_VOICE"]).strip()
    weight = max(1, min(10, int(payload.get("weight", 1) or 1)))
    bots.append(
        {
            "botId": bid,
            "name": name,
            "ttsVoice": voice,
            "weight": weight,
            "enabled": True,
        }
    )
    state["bots"] = bots
    save_state(state)
    return {
        "ok": True,
        "botId": bid,
        "deploymentProfile": ACTIVE_PROFILE.to_dict(),
        "activeBots": bots,
    }


def _bots_remove(state: dict, payload: dict, bots: list[dict]) -> dict:
    bid = sanitize_bot_id(payload.get("botId"))
    if bid == "default":
        return {
            "ok": False,
            "error": "預設主 Bot (default) 不可移除。",
            "activeBots": bots,
        }
    filtered = [b for b in bots if b["botId"] != bid]
    state["bots"] = filtered
    # Clean up isolated chat histories for the removed bot
    prefix = f"{bid}:"
    for bucket in ("chats", "turns", "chat_days"):
        for k in list(state[bucket].keys()):
            if k.startswith(prefix):
                state[bucket].pop(k, None)
    save_state(state)
    return {
        "ok": True,
        "removedBotId": bid,
        "deploymentProfile": ACTIVE_PROFILE.to_dict(),
        "activeBots": filtered,
    }


def cmd_manage_bots(payload: dict) -> dict:
    """List, add, or remove bots on the unified single-website runtime.

    Strictly refuses adding a 2nd bot when running in 1C/1G constrained mode (<= 1 GB RAM).
    """
    state = load_state()
    action = str(payload.get("action") or "list").strip().lower()
    bots: list[dict] = list(state["bots"])

    if action == "list":
        return _bots_list(bots)
    if action == "add":
        return _bots_add(state, payload, bots)
    if action == "remove":
        return _bots_remove(state, payload, bots)
    return {"ok": False, "error": f"Unsupported action: {action}"}


def cmd_update_config(payload: dict) -> dict:
    state = load_state()
    cfg = state["config"]
    for key, default_val in DEFAULT_CONFIG.items():
        if key in payload:
            val = payload[key]
            # The browser only ever sees the masked allowlist; echoing it back must not overwrite it.
            if key == "ALLOWED_USER_IDS" and str(val).strip().startswith(MASK):
                continue
            if isinstance(default_val, int):
                try:
                    num = int(val)
                    cfg[key] = max(
                        0
                        if key
                        in (
                            "CONVERSATION_MAX_TURNS",
                            "DAILY_REQUEST_LIMIT",
                            "ZEN_MAX_TOKENS",
                        )
                        else 1,
                        num,
                    )
                except (TypeError, ValueError):
                    pass
            else:
                cfg[key] = str(val).strip()
    state["config"] = cfg
    save_state(state)
    return {"ok": True, "config": public_config(cfg)}


def _check_summary(res: "subprocess.CompletedProcess[str]") -> dict:
    return {
        "exitCode": res.returncode,
        "output": (res.stdout + res.stderr).strip(),
    }


def cmd_run_tests() -> dict:
    t0 = time.monotonic()
    venv_dir = str(Path(sys.executable).parent)
    sub_env = {
        **os.environ,
        "PATH": venv_dir + os.pathsep + os.environ.get("PATH", ""),
        "PYTHONUTF8": "1",
        "PYTHONIOENCODING": "utf-8",
    }
    pytest_res = subprocess.run(  # nosec B603 B607 - fixed argv, no user input
        ["python", "-m", "pytest", "-q", "--cov=bot", "--cov=main"],
        check=False,
        cwd=str(BOT_REPO),
        env=sub_env,
        shell=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=60,
    )
    ruff_res = subprocess.run(  # nosec B603 B607 - fixed argv, no user input
        ["python", "-m", "ruff", "check", "."],
        check=False,
        cwd=str(BOT_REPO),
        env=sub_env,
        shell=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=30,
    )
    mypy_res = subprocess.run(  # nosec B603 B607 - fixed argv, no user input
        ["python", "-m", "mypy", "bot/", "main.py", "--ignore-missing-imports"],
        check=False,
        cwd=str(BOT_REPO),
        env=sub_env,
        shell=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=30,
    )
    return {
        "ok": pytest_res.returncode == 0
        and ruff_res.returncode == 0
        and mypy_res.returncode == 0,
        "elapsedMs": round((time.monotonic() - t0) * 1000, 1),
        "pytest": _check_summary(pytest_res),
        "ruff": _check_summary(ruff_res),
        "mypy": _check_summary(mypy_res),
    }
