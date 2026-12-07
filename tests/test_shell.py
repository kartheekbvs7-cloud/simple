"""Constraint tests for the static skills browser shell (index.html).

The shell must work unchanged from any preview/production origin, so it may only
issue root-relative requests, must not reference a host or port, and must not
depend on any external CDN. These tests run without a browser: they assert on the
served markup plus a Node syntax check of the inline script.
"""

import os
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INDEX = os.path.join(ROOT, "index.html")


def read_index():
    with open(INDEX, encoding="utf-8") as fh:
        return fh.read()


class ShellConstraintTests(unittest.TestCase):
    def setUp(self):
        self.html = read_index()

    def test_shell_is_not_the_placeholder(self):
        self.assertNotIn("Jane Doe", self.html)
        self.assertIn("api/manifest", self.html)

    def test_no_host_or_port_references(self):
        for needle in ("localhost", "127.0.0.1", "0.0.0.0", "http://", "https://"):
            with self.subTest(needle=needle):
                self.assertNotIn(needle, self.html)
        # No "host:port" style literals anywhere in the document.
        self.assertIsNone(re.search(r":\d{2,5}(?:/|\b)", self.html))

    def test_no_external_or_extra_assets(self):
        # Single inline script, no src=/href= to any fetched resource.
        self.assertEqual(len(re.findall(r"<script", self.html)), 1)
        self.assertIsNone(re.search(r"<script[^>]*\ssrc=", self.html))
        self.assertIsNone(re.search(r"<link\b", self.html))
        self.assertIsNone(re.search(r"<img\b", self.html))

    def test_uses_documented_api_routes(self):
        self.assertIn("'/api/manifest'", self.html)
        self.assertIn("'/api/skills/'", self.html)
        self.assertIn("'/raw'", self.html)
        self.assertIn("'/api/health'", self.html)
        self.assertIn("window.location.origin + '/skills/'", self.html)

    def test_fetch_targets_are_root_relative(self):
        targets = re.findall(r"fetch(?:Text|Json)?\(\s*'([^']+)'", self.html)
        self.assertTrue(targets, "expected at least one fetch target")
        for target in targets:
            with self.subTest(target=target):
                self.assertTrue(target.startswith("/"), f"not root-relative: {target}")

    def test_handles_fetch_errors_inline(self):
        self.assertIn("showError", self.html)
        self.assertIn("catch", self.html)
        # A failed manifest must not leave the user staring at an empty panel.
        self.assertIn("Manifest unavailable", self.html)

    @unittest.skipUnless(shutil.which("node"), "node is required for the syntax check")
    def test_inline_script_parses(self):
        blocks = re.findall(r"<script>(.*?)</script>", self.html, re.S)
        self.assertEqual(len(blocks), 1)
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "inline.js")
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(blocks[0])
            proc = subprocess.run(
                ["node", "--check", path], capture_output=True, text=True, timeout=30
            )
        self.assertEqual(proc.returncode, 0, proc.stderr)


if __name__ == "__main__":
    unittest.main()
