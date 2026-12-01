import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pardo_connection


class ExecutableDiscoveryTests(unittest.TestCase):
    def test_picks_latest_executable_in_same_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            agent_exe = root / "PardoAgent.exe"
            agent_exe.touch()
            old = root / "帕朵一号-v2.9.25.exe"
            new = root / "帕朵一号-v2.9.26.exe"
            old.touch()
            new.touch()
            with patch.dict("os.environ", {"PARDO_EXE": ""}), \
                 patch.object(pardo_connection.sys, "frozen", True, create=True), \
                 patch.object(pardo_connection.sys, "executable", str(agent_exe)):
                self.assertEqual(pardo_connection.executable(), new)


if __name__ == "__main__":
    unittest.main()
