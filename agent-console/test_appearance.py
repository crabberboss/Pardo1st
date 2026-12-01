"""Verify appearance settings survive HTTP requests in a stable file."""
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

import server


class AppearanceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.patch = patch.object(server, "APPEARANCE_FILE", Path(self.directory.name) / "appearance.json")
        self.patch.start()
        self.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.http.server_address[1]}/api/appearance"

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join(timeout=2)
        self.patch.stop()
        self.directory.cleanup()

    def post(self, data):
        request = urllib.request.Request(
            self.url, data=json.dumps(data).encode(), method="POST",
            headers={"Content-Type": "application/json", "X-Agent-Request": "1"},
        )
        return json.load(urllib.request.urlopen(request))

    def test_save_and_reload_theme(self):
        before = json.load(urllib.request.urlopen(self.url))
        self.assertFalse(before["saved"])
        self.post({"theme": "ink", "font-size": "large", "density": "compact"})
        after = json.load(urllib.request.urlopen(self.url))
        self.assertTrue(after["saved"])
        self.assertEqual(after["settings"], {"theme": "ink", "font-size": "large", "density": "compact"})
        self.assertEqual(json.loads(server.APPEARANCE_FILE.read_text(encoding="utf-8")), after["settings"])

    def test_invalid_value_does_not_replace_saved_settings(self):
        self.post({"theme": "paper", "font-size": "normal", "density": "comfortable"})
        with self.assertRaises(urllib.error.HTTPError) as context:
            self.post({"theme": "unknown", "font-size": "normal", "density": "comfortable"})
        self.assertEqual(context.exception.code, 400)
        self.assertEqual(json.load(urllib.request.urlopen(self.url))["settings"]["theme"], "paper")


if __name__ == "__main__":
    unittest.main()
