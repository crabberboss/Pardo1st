import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import patch

import server


class SessionPersistenceTests(unittest.TestCase):
    def test_sessions_survive_server_restart_and_backup_recovers_corruption(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(server, "SESSIONS_FILE", Path(directory) / "sessions.json"):
            first = {"sessions": [{"id": "one", "title": "旧对话", "messages": [
                {"role": "user", "content": "你好"}]}], "active": "one"}
            second = {"sessions": first["sessions"] + [{"id": "two", "title": "新对话", "messages": []}],
                      "active": "two"}
            server.write_sessions(first)
            server.write_sessions(second)
            self.assertEqual(server.load_sessions()["active"], "two")
            server.SESSIONS_FILE.write_text("broken", encoding="utf-8")
            self.assertEqual(server.load_sessions()["sessions"], first["sessions"])

    def test_http_sessions_round_trip(self):
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(server, "SESSIONS_FILE", Path(directory) / "sessions.json"):
            http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
            worker = threading.Thread(target=http.serve_forever, daemon=True)
            worker.start()
            try:
                url = f"http://127.0.0.1:{http.server_port}/api/sessions"
                payload = {"sessions": [{"id": "one", "title": "保留记录", "messages": []}], "active": "one"}
                request = urllib.request.Request(url, data=json.dumps(payload).encode(), method="POST",
                    headers={"X-Agent-Request": "1", "Content-Type": "application/json"})
                with urllib.request.urlopen(request) as response:
                    self.assertEqual(json.load(response)["active"], "one")
                with urllib.request.urlopen(url) as response:
                    self.assertEqual(json.load(response)["sessions"], payload["sessions"])
            finally:
                http.shutdown()
                http.server_close()
                worker.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
