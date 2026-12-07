"""Drives the browser-shell harness (tests/shell_harness.mjs) against a live server.

Spawns `node server.js`, then runs the harness which executes the real inline
<script> from index.html inside a minimal DOM stub and asserts on the rendered
output: the skill list, click-to-load markdown, the copy snippet, and the inline
error paths. Skipped when node is unavailable.
"""

import os
import shutil
import socket
import subprocess
import time
import unittest
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(ROOT, "server.js")
HARNESS = os.path.join(ROOT, "tests", "shell_harness.mjs")


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@unittest.skipUnless(shutil.which("node"), "node is required")
class ShellBrowserHarnessTests(unittest.TestCase):
    proc = None
    base = None

    @classmethod
    def setUpClass(cls):
        port = free_port()
        cls.base = f"http://127.0.0.1:{port}"
        cls.proc = subprocess.Popen(
            ["node", SERVER],
            cwd=ROOT,
            env={**os.environ, "PORT": str(port), "HOST": "127.0.0.1"},
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        deadline = time.time() + 20
        while time.time() < deadline:
            if cls.proc.poll() is not None:
                raise AssertionError(f"server exited early:\n{cls.proc.stdout.read()}")
            try:
                urllib.request.urlopen(f"{cls.base}/api/health", timeout=1).read()
                return
            except Exception:
                time.sleep(0.2)
        raise AssertionError("server did not become ready")

    @classmethod
    def tearDownClass(cls):
        if cls.proc is None:
            return
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()

    def test_browser_shell_renders_and_handles_errors(self):
        proc = subprocess.run(
            ["node", HARNESS, self.base],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
        output = proc.stdout + proc.stderr
        self.assertEqual(proc.returncode, 0, f"harness failed:\n{output}")
        self.assertIn("all browser-shell checks passed", proc.stdout)
        # Guard against silent skips: the harness must actually assert the list.
        self.assertIn("ok   every manifest skill is listed", proc.stdout)
        self.assertIn("ok   copy button copies the pull snippet", proc.stdout)
        self.assertIn("ok   manifest failure shows an inline error", proc.stdout)


if __name__ == "__main__":
    unittest.main()
