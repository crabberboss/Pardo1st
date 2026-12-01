import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import patch

import server


class UploadTests(unittest.TestCase):
    def test_large_text_upload_reaches_import_without_eight_mb_rejection(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(server, "UPLOAD_DIR", Path(directory)):
            http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
            worker = threading.Thread(target=http.serve_forever, daemon=True)
            worker.start()
            try:
                content = b"A" * 8_000_001
                request = urllib.request.Request(
                    f"http://127.0.0.1:{http.server_port}/api/upload", data=content,
                    headers={"X-Agent-Request": "1", "X-Agent-Filename": "novel.txt"}, method="POST")
                with urllib.request.urlopen(request) as response:
                    token = json.load(response)["upload_token"]

                def fake_pardo(path, payload=None, method=None):
                    if path == "/api/state":
                        return {"archives": [{"id": 7, "name": "测试库"}]}
                    if path == "/api/import":
                        self.assertEqual(payload["archive_id"], 7)
                        self.assertEqual(payload["filename"], "novel.txt")
                        return {"ok": True}
                    raise AssertionError(path)

                with patch.object(server, "pardo", side_effect=fake_pardo), \
                        patch.object(server.pardo_connection, "control", return_value={"ok": True}):
                    result = server.handle_attachment("导入测试库", {"upload_token": token})
                self.assertEqual(result["archive_id"], 7)
                self.assertFalse(list(Path(directory).iterdir()))
            finally:
                http.shutdown()
                http.server_close()
                worker.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
