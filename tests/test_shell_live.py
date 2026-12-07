"""Live smoke test: start server.js on an ephemeral port and check the browser shell
plus every endpoint the shell calls. Skipped when node is unavailable."""

import json
import os
import shutil
import socket
import subprocess
import time
import unittest
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(ROOT, "server.js")


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@unittest.skipUnless(shutil.which("node"), "node is required")
class ShellLiveTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port = free_port()
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.proc = subprocess.Popen(
            ["node", SERVER],
            cwd=ROOT,
            env={**os.environ, "PORT": str(cls.port), "HOST": "127.0.0.1"},
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                urllib.request.urlopen(f"{cls.base}/api/health", timeout=1).read()
                return
            except Exception:
                time.sleep(0.2)
        raise AssertionError("server did not start")

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()

    def get(self, path):
        with urllib.request.urlopen(f"{self.base}{path}", timeout=5) as res:
            return res.status, res.headers, res.read().decode("utf-8")

    def test_root_is_the_skills_browser(self):
        status, headers, body = self.get("/")
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers["Content-Type"])
        self.assertNotIn("Jane Doe", body)
        self.assertIn("Agent Skills", body)

    def test_manifest_shape_feeds_every_list_field(self):
        _, _, body = self.get("/api/manifest")
        manifest = json.loads(body)
        self.assertTrue(manifest["skills"])
        for skill in manifest["skills"]:
            for field in ("id", "version", "appliesTo", "tags", "tokens"):
                self.assertIn(field, skill, f"{skill.get('id')} missing {field}")
            with self.subTest(skill=skill["id"]):
                status, headers, raw = self.get(f"/api/skills/{skill['id']}/raw")
                self.assertEqual(status, 200)
                self.assertIn("markdown", headers["Content-Type"])
                self.assertTrue(raw.startswith("---"), "frontmatter should be present")

    def test_direct_markdown_pull_path_works(self):
        _, _, body = self.get("/api/manifest")
        for skill in json.loads(body)["skills"]:
            with self.subTest(skill=skill["id"]):
                status, _, _ = self.get(f"/skills/{skill['id']}.md")
                self.assertEqual(status, 200)

    def test_unknown_skill_is_json_error(self):
        try:
            self.get("/api/skills/does-not-exist/raw")
            self.fail("expected 404")
        except urllib.error.HTTPError as err:
            self.assertEqual(err.code, 404)
            payload = json.loads(err.read().decode("utf-8"))
            self.assertEqual(payload["error"], "skill_not_found")


if __name__ == "__main__":
    unittest.main()
