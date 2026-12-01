import tempfile
import unittest
import json
import threading
import urllib.request
from pathlib import Path
from unittest.mock import patch

import server


class AgentConfigTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.patchers = [
            patch.object(server, "SYSTEM_PROMPT_FILE", root / "system.txt"),
            patch.object(server, "GUIDE_PROMPT_FILE", root / "guide.txt"),
            patch.object(server, "RULES_FILE", root / "rules.txt"),
            patch.object(server, "TUNING_FILE", root / "tuning.json"),
            patch.object(server, "SNAPSHOT_DIR", root / "snapshots"),
        ]
        for patcher in self.patchers:
            patcher.start()

    def tearDown(self):
        for patcher in reversed(self.patchers):
            patcher.stop()
        self.temp.cleanup()

    def test_save_creates_snapshot_and_restore_recovers_previous_rules(self):
        original = server.read_agent_config()
        changed = server.write_agent_config({
            "revision": original["revision"], "system_prompt": "新的主提示词",
            "guide_prompt": original["guide_prompt"], "rules": "先核对结果",
            "tuning": {"auto_retry": True, "retry_max": 1},
        })
        self.assertEqual(changed["rules"], "先核对结果")
        self.assertEqual(len(changed["snapshots"]), 1)
        restored = server.restore_agent_config(changed["snapshots"][0]["id"], changed["revision"])
        self.assertEqual(restored["system_prompt"], original["system_prompt"])
        self.assertEqual(restored["rules"], "")
        self.assertEqual(len(restored["snapshots"]), 2)

    def test_stale_revision_cannot_overwrite_external_edit(self):
        original = server.read_agent_config()
        server.SYSTEM_PROMPT_FILE.write_text("外部修改", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "其他位置修改"):
            server.write_agent_config({**original, "revision": original["revision"]})
        self.assertEqual(server.SYSTEM_PROMPT_FILE.read_text(encoding="utf-8"), "外部修改")

    def test_http_config_save_and_snapshot(self):
        http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        url = f"http://127.0.0.1:{http.server_port}/api/agent-config"
        try:
            with urllib.request.urlopen(url) as response:
                original = json.load(response)
            payload = {**original, "action": "save", "rules": "核对完成结果"}
            request = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json", "X-Agent-Request": "1"}, method="POST")
            with urllib.request.urlopen(request) as response:
                saved = json.load(response)
            self.assertEqual(saved["rules"], "核对完成结果")
            self.assertEqual(len(saved["snapshots"]), 1)
        finally:
            http.shutdown()
            http.server_close()
            thread.join(timeout=3)

    @patch("server.time.sleep")
    @patch("server.pardo")
    def test_transient_model_error_retries_but_auth_error_does_not(self, pardo, _sleep):
        pardo.side_effect = [ValueError("API 请求 HTTP 503"), {"content": "正常"}]
        self.assertEqual(server.model_complete([{"role": "user", "content": "测试"}]), "正常")
        self.assertEqual(pardo.call_count, 2)
        pardo.reset_mock()
        pardo.side_effect = ValueError("API 请求 HTTP 401")
        with self.assertRaisesRegex(ValueError, "401"):
            server.model_complete([{"role": "user", "content": "测试"}])
        self.assertEqual(pardo.call_count, 1)


if __name__ == "__main__":
    unittest.main()
