"""Checks that conversation permissions are enforced by the HTTP backend."""
import json
import subprocess
import threading
import unittest
import urllib.request
from unittest.mock import patch

import server


class PermissionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.thread = threading.Thread(target=cls.http.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = f"http://127.0.0.1:{cls.http.server_address[1]}/api/ask"

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.thread.join(timeout=2)

    def ask(self, **fields):
        body = {"message": "请处理", "history": [], **fields}
        request = urllib.request.Request(
            self.url, data=json.dumps(body).encode("utf-8"), method="POST",
            headers={"Content-Type": "application/json", "X-Agent-Request": "1"},
        )
        with urllib.request.urlopen(request) as response:
            return json.load(response)

    def test_none_uses_guidance_without_processing_attachment(self):
        with patch.object(server, "guide", return_value={"reply": "操作指引", "tool": "chat"}) as guide, \
             patch.object(server, "route") as route, \
             patch.object(server, "handle_attachment") as attachment:
            result = self.ask(permission="none", attachment={"name": "小说.txt"})
        self.assertEqual(result["reply"], "操作指引")
        self.assertIn("小说.txt", guide.call_args.args[0])
        route.assert_not_called()
        attachment.assert_not_called()

    def test_workspace_blocks_computer_and_file_tools(self):
        for tool in ("computer", "read_file", "write_file"):
            with self.subTest(tool=tool), \
                 patch.object(server, "route", return_value={"tool": tool, "command": "echo test", "path": "x"}), \
                 patch.object(server.subprocess, "run") as run:
                result = self.ask(permission="workspace")
            self.assertTrue(result["blocked"])
            self.assertEqual(result["tool"], "chat")
            run.assert_not_called()

    def test_full_allows_explicit_computer_tool(self):
        completed = subprocess.CompletedProcess(args=[], returncode=0, stdout="test\n", stderr="")
        with patch.object(server, "route", return_value={"tool": "computer", "command": "echo test"}), \
             patch.object(server.subprocess, "run", return_value=completed) as run:
            result = self.ask(permission="full")
        self.assertEqual(result["tool"], "computer")
        self.assertIn("test", result["reply"])
        run.assert_called_once()

    def test_missing_permission_defaults_to_guidance(self):
        with patch.object(server, "guide", return_value={"reply": "操作指引", "tool": "chat"}) as guide, \
             patch.object(server, "route") as route:
            self.ask()
        guide.assert_called_once()
        route.assert_not_called()


if __name__ == "__main__":
    unittest.main()
