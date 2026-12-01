"""Discover the real Pardo desktop process and its authenticated control API."""
from __future__ import annotations

import json
import ctypes
import os
import subprocess
import sys
import time
import urllib.request
import urllib.error
from pathlib import Path
import re


RUNTIME_FILE = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "PardoOne" / "runtime.json"
PARDO_EXE_NAME = re.compile(r"帕朵一号-v(\d+(?:\.\d+)*)\.exe$", re.I)


def discover() -> dict | None:
    try:
        info = json.loads(RUNTIME_FILE.read_text(encoding="utf-8"))
        url = str(info["url"])
        if not url.startswith("http://127.0.0.1:"):
            return None
        request = urllib.request.Request(url + "/api/control/state",
            headers={"X-Pardo-Control-Token": str(info["token"])})
        with urllib.request.urlopen(request, timeout=2) as response:
            info["ui_state"] = json.load(response)
        return info
    except (OSError, ValueError, KeyError, TimeoutError):
        return None


def executable() -> Path:
    explicit = os.environ.get("PARDO_EXE")
    if explicit:
        return Path(explicit)
    release_dir = (Path(sys.executable).resolve().parent if getattr(sys, "frozen", False)
                   else Path(__file__).resolve().parent)
    candidates = []
    for path in release_dir.glob("帕朵一号-v*.exe"):
        match = PARDO_EXE_NAME.fullmatch(path.name)
        if match:
            candidates.append((tuple(int(part) for part in match.group(1).split(".")), path))
    if candidates:
        return max(candidates, key=lambda item: item[0])[1]
    raise RuntimeError(f"找不到帕朵一号程序；请将帕朵一号 EXE 放在 {release_dir}，或设置 PARDO_EXE。")


def connect_or_start(timeout: float = 60) -> dict:
    info = discover()
    if info and info["ui_state"].get("ready"):
        return info
    if not info:
        exe = executable()
        if not exe.is_file():
            raise RuntimeError(f"找不到帕朵一号程序：{exe}")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        subprocess.Popen([str(exe)], cwd=str(exe.parent), creationflags=flags)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        info = discover()
        if info and info["ui_state"].get("ready"):
            return info
        time.sleep(.4)
    raise RuntimeError("帕朵一号未能在规定时间内启动或发布控制入口")


def control(path: str, payload: dict | None = None, timeout: float = 130) -> dict:
    info = discover()
    if not info:
        raise ValueError("帕朵一号控制服务未连接")
    if path == "/api/control/command" and isinstance(payload, dict) and payload.get("action") == "window.show":
        try:
            ctypes.windll.user32.AllowSetForegroundWindow(int(info["pid"]))
        except (AttributeError, OSError, ValueError):
            pass
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(info["url"] + path, data=data,
        headers={"X-Pardo-Control-Token": info["token"], "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        try:
            detail = json.load(exc).get("error", str(exc))
        except (ValueError, OSError):
            detail = str(exc)
        raise ValueError(f"帕朵控制接口 {path} 返回 HTTP {exc.code}：{detail}") from exc
