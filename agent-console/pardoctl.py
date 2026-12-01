"""Command line client for the running Pardo desktop window.

Usage: pardoctl.py state | events [sequence] | command '{"action":"ui.navigate","view":"kb"}'
       pardoctl.py api GET /api/state
       pardoctl.py api POST /api/archive '{"name":"示例"}'
"""
from __future__ import annotations

import json
import sys

from pardo_connection import control, discover


def main(argv: list[str]) -> int:
    try:
        if not discover():
            raise ValueError("帕朵一号独立窗口未运行")
        if not argv or argv[0] == "state":
            result = control("/api/control/state")
        elif argv[0] == "events":
            after = int(argv[1]) if len(argv) > 1 else 0
            result = control(f"/api/control/events?after={after}")
        elif argv[0] == "command" and len(argv) == 2:
            result = control("/api/control/command", json.loads(argv[1]))
        elif argv[0] == "api" and len(argv) in (3, 4):
            method, path = argv[1:3]
            if method not in ("GET", "POST", "DELETE") or not path.startswith("/api/"):
                raise ValueError("API 方法或路径无效")
            import urllib.request
            info = discover()
            body = json.dumps(json.loads(argv[3]), ensure_ascii=False).encode() if len(argv) == 4 else None
            request = urllib.request.Request(info["url"] + path, data=body,
                headers={"Content-Type": "application/json"}, method=method)
            with urllib.request.urlopen(request, timeout=120) as response:
                result = json.load(response)
        else:
            raise ValueError("用法：state | events [序号] | command JSON | api GET/POST 路径 [JSON]")
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except (OSError, ValueError, TimeoutError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
