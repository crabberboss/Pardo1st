"""Double-clickable native window for the independent Agent console."""
from __future__ import annotations

import socket
import threading
import ctypes

import webview

import server as agent_server
import pardo_connection


class DesktopBridge:
    def __init__(self) -> None:
        self._window = None
        self._maximized = False
        self._resize = None

    def window_minimize(self) -> None:
        self._window.minimize()

    def window_toggle_maximize(self) -> bool:
        self._maximized = not self._maximized
        if self._maximized:
            self._window.maximize()
        else:
            self._window.restore()
        return self._maximized

    def window_close(self) -> None:
        self._window.destroy()

    def window_begin_resize(self, edge: str) -> bool:
        if edge not in {"left", "right", "top", "bottom", "top-left", "top-right",
                        "bottom-left", "bottom-right"} or self._maximized or not self._window.native:
            return False
        native = self._window.native
        scale = native._scale
        self._resize = (edge, native.Width / scale, native.Height / scale, -1)
        return True

    def window_resize_by(self, delta_x: float, delta_y: float, sequence: int) -> bool:
        if not self._resize or self._maximized:
            return False
        edge, original_width, original_height, last_sequence = self._resize
        if sequence <= last_sequence:
            return False
        self._resize = (edge, original_width, original_height, sequence)
        from webview.window import FixPoint
        width = original_width + (float(delta_x) if "right" in edge else -float(delta_x) if "left" in edge else 0)
        height = original_height + (float(delta_y) if "bottom" in edge else -float(delta_y) if "top" in edge else 0)
        width = max(self._window.min_size[0], round(width))
        height = max(self._window.min_size[1], round(height))
        anchor = (FixPoint.EAST if "left" in edge else FixPoint.WEST) | (FixPoint.SOUTH if "top" in edge else FixPoint.NORTH)
        self._window.resize(width, height, anchor)
        return True

    def open_reader(self) -> dict:
        pardo_connection.control("/api/control/command", {"action": "window.show"})
        return pardo_connection.control("/api/control/command", {"action": "reader.open"})


def free_port(start: int) -> int:
    for port in range(start, start + 100):
        with socket.socket() as connection:
            try:
                connection.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("找不到可用的本机端口")


def show_error(error: Exception) -> None:
    text = str(error) or error.__class__.__name__
    try:
        ctypes.windll.user32.MessageBoxW(0, text, "帕朵 Agent 启动失败", 0x10)
    except Exception:
        pass


def centered_window_geometry() -> tuple[int, int, int, int]:
    class Rect(ctypes.Structure):
        _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long),
                    ("right", ctypes.c_long), ("bottom", ctypes.c_long)]

    work_area = Rect()
    if not ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(work_area), 0):
        raise OSError("无法读取屏幕可用区域")
    available_width = work_area.right - work_area.left
    available_height = work_area.bottom - work_area.top
    width = min(1320, available_width)
    height = min(850, available_height)
    x = work_area.left + (available_width - width) // 2
    y = work_area.top + (available_height - height) // 2
    return width, height, x, y


def main() -> None:
    agent_http = None
    try:
        info = pardo_connection.connect_or_start()
        agent_server.PARDO_URL = info["url"]

        agent_port = free_port(8777)
        agent_http = agent_server.ThreadingHTTPServer(("127.0.0.1", agent_port), agent_server.Handler)
        threading.Thread(target=agent_http.serve_forever, daemon=True).start()
        width, height, x, y = centered_window_geometry()
        bridge = DesktopBridge()
        window = webview.create_window("帕朵 Agent", f"http://127.0.0.1:{agent_port}",
                              width=width, height=height, x=x, y=y,
                              min_size=(min(600, width), min(420, height)),
                              background_color="#f7f1eb", text_select=True, js_api=bridge,
                              frameless=True, easy_drag=False)
        bridge._window = window
        window.events.maximized += lambda: setattr(bridge, "_maximized", True)
        window.events.restored += lambda: setattr(bridge, "_maximized", False)
        webview.start(gui="edgechromium", private_mode=False,
                      storage_path=str(agent_server.APPEARANCE_FILE.parent / "WebView"))
    except Exception as exc:
        show_error(exc)
    finally:
        if agent_http:
            agent_http.shutdown()
            agent_http.server_close()


if __name__ == "__main__":
    main()
