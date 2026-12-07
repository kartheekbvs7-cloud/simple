"""End-to-end tests for the zero-dependency skills server (server.js).

Spawns `node server.js` on an ephemeral port (passed through env, never baked into
the source), then checks every documented route, the ETag/304 behaviour, the CORS
preflight, the SPA fallback, and the path-traversal guard.

Skipped when node is not installed.
"""
import hashlib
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
SKILLS_DIR = os.path.join(ROOT, "skills")
SERVER = os.path.join(ROOT, "server.js")


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def skill_files():
    return sorted(name for name in os.listdir(SKILLS_DIR) if name.endswith(".md"))


@unittest.skipUnless(shutil.which("node"), "node is required to exercise server.js")
class ServerTests(unittest.TestCase):
    proc = None
    base = None

    @classmethod
    def setUpClass(cls):
        port = free_port()
        env = {**os.environ, "PORT": str(port), "HOST": "127.0.0.1"}
        cls.proc = subprocess.Popen(
            ["node", SERVER],
            cwd=ROOT,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        cls.base = f"http://127.0.0.1:{port}"

        deadline = time.time() + 20
        last = None
        while time.time() < deadline:
            if cls.proc.poll() is not None:
                raise AssertionError(f"server exited early:\n{cls.proc.stdout.read()}")
            try:
                with urllib.request.urlopen(f"{cls.base}/api/health", timeout=1) as res:
                    if res.status == 200:
                        return
            except Exception as exc:  # noqa: BLE001 - retry until the deadline
                last = exc
                time.sleep(0.15)
        cls.tearDownClass()
        raise AssertionError(f"server never became ready: {last}")

    @classmethod
    def tearDownClass(cls):
        if cls.proc and cls.proc.poll() is None:
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
                cls.proc.wait(timeout=5)

    # --- helpers ---------------------------------------------------------

    def request(self, path, method="GET", headers=None):
        req = urllib.request.Request(
            f"{self.base}{path}", method=method, headers=headers or {}
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return res.status, dict(res.headers), res.read()
        except urllib.error.HTTPError as err:
            return err.code, dict(err.headers), err.read()

    def json_at(self, path, headers=None):
        status, hdrs, body = self.request(path, headers=headers)
        self.assertEqual(status, 200, body[:200])
        return json.loads(body), hdrs

    # --- static shell ----------------------------------------------------

    def test_root_serves_index_html(self):
        status, hdrs, body = self.request("/")
        self.assertEqual(status, 200)
        self.assertIn("text/html", hdrs["Content-Type"])
        self.assertTrue(body.strip())

    def test_spa_fallback_for_unknown_non_file_route(self):
        status, hdrs, body = self.request("/skills/browser/deep-link")
        self.assertEqual(status, 200)
        self.assertIn("text/html", hdrs["Content-Type"])
        self.assertTrue(body.strip())

    def test_unknown_asset_is_404(self):
        status, hdrs, _ = self.request("/does-not-exist.js")
        self.assertEqual(status, 404)
        self.assertIn("application/json", hdrs["Content-Type"])

    # --- health ----------------------------------------------------------

    def test_health_payload(self):
        doc, _ = self.json_at("/api/health")
        self.assertEqual(doc["status"], "ok")
        self.assertIsInstance(doc["uptime"], (int, float))
        self.assertIsInstance(doc["version"], str)

    # --- manifest --------------------------------------------------------

    def test_manifest_matches_disk(self):
        doc, hdrs = self.json_at("/api/manifest")
        self.assertEqual(doc["format"], "agent-skills/1")
        self.assertEqual(len(doc["skills"]), len(skill_files()))
        self.assertEqual(
            [entry["id"] for entry in doc["skills"]],
            [name[: -len(".md")] for name in skill_files()],
        )
        for entry in doc["skills"]:
            with open(os.path.join(ROOT, entry["file"]), "rb") as fh:
                digest = hashlib.sha256(fh.read()).hexdigest()
            self.assertEqual(entry["sha256"], digest)
            self.assertNotIn("body", entry)
            self.assertNotIn("summary", entry)
        self.assertTrue(hdrs["ETag"].startswith('"') and hdrs["ETag"].endswith('"'))

    def test_manifest_etag_and_304(self):
        _, hdrs = self.json_at("/api/manifest")
        etag = hdrs["ETag"]
        status, _, body = self.request("/api/manifest", headers={"If-None-Match": etag})
        self.assertEqual(status, 304)
        self.assertEqual(body, b"")

    def test_manifest_revalidates_always(self):
        for path in ("/api/manifest", "/api/skills", "/api/health"):
            with self.subTest(path=path):
                _, hdrs, _ = self.request(path)
                self.assertEqual(hdrs["Cache-Control"], "public, max-age=0, must-revalidate")

    # --- skills collection ----------------------------------------------

    def test_skills_is_array_of_summaries(self):
        doc, _ = self.json_at("/api/skills")
        self.assertIsInstance(doc, list)
        self.assertEqual(len(doc), len(skill_files()))
        for entry in doc:
            self.assertIn("id", entry)
            self.assertIn("sha256", entry)
            self.assertNotIn("body", entry)

    # --- single skill ----------------------------------------------------

    def test_skill_parsed_has_frontmatter_and_body(self):
        doc, _ = self.json_at("/api/skills/human-first-output")
        self.assertEqual(doc["id"], "human-first-output")
        self.assertIn("summary", doc["frontmatter"])
        self.assertIn("## Rules", doc["body"])
        self.assertEqual(len(doc["sha256"]), 64)

    def test_skill_raw_endpoints_agree(self):
        api = self.request("/api/skills/human-first-output/raw")
        direct = self.request("/skills/human-first-output.md")
        self.assertEqual(api[0], 200)
        self.assertEqual(direct[0], 200)
        self.assertIn("text/markdown", api[1]["Content-Type"])
        self.assertIn("text/markdown", direct[1]["Content-Type"])
        self.assertEqual(api[2], direct[2])
        with open(os.path.join(SKILLS_DIR, "human-first-output.md"), "rb") as fh:
            self.assertEqual(api[2], fh.read())

    def test_skill_304(self):
        _, hdrs, _ = self.request("/api/skills/token-lean-reasoning/raw")
        status, _, _ = self.request(
            "/api/skills/token-lean-reasoning/raw",
            headers={"If-None-Match": hdrs["ETag"]},
        )
        self.assertEqual(status, 304)

    def test_unknown_skill_returns_404_json(self):
        for path in ("/api/skills/nope", "/api/skills/nope/raw", "/skills/nope.md"):
            with self.subTest(path=path):
                status, hdrs, body = self.request(path)
                self.assertEqual(status, 404)
                self.assertIn("application/json", hdrs["Content-Type"])
                self.assertEqual(json.loads(body)["error"], "skill_not_found")

    def test_unknown_api_route_returns_404_json(self):
        status, hdrs, body = self.request("/api/does-not-exist")
        self.assertEqual(status, 404)
        self.assertIn("application/json", hdrs["Content-Type"])

    # --- CORS ------------------------------------------------------------

    def test_cors_headers_on_get(self):
        _, hdrs, _ = self.request("/api/manifest")
        self.assertEqual(hdrs["Access-Control-Allow-Origin"], "*")

    def test_options_preflight_is_204(self):
        status, hdrs, body = self.request(
            "/api/skills/human-first-output",
            method="OPTIONS",
            headers={"Origin": "https://example.com", "Access-Control-Request-Method": "GET"},
        )
        self.assertEqual(status, 204)
        self.assertEqual(body, b"")
        self.assertEqual(hdrs["Access-Control-Allow-Origin"], "*")
        self.assertIn("GET", hdrs["Access-Control-Allow-Methods"])
        self.assertIn("OPTIONS", hdrs["Access-Control-Allow-Methods"])
        allowed = hdrs["Access-Control-Allow-Headers"].lower()
        self.assertIn("if-none-match", allowed)
        self.assertIn("content-type", allowed)

    # --- traversal guard -------------------------------------------------

    def test_dotdot_paths_stay_inside_root(self):
        # `..` is collapsed by the URL parser before routing, so these probes land
        # on an in-root file instead of escaping. Verify nothing outside is served.
        with open(os.path.join(ROOT, "package.json"), "rb") as fh:
            root_pkg = fh.read()
        for path in ("/../package.json", "/%2e%2e/package.json", "/skills/../../package.json"):
            with self.subTest(path=path):
                status, _, body = self.request(path)
                self.assertEqual(status, 200)
                self.assertEqual(body, root_pkg)
                self.assertNotIn(b"/opt/render", body)

    def test_resolve_inside_root_rejects_escapes(self):
        # Direct unit coverage of the guard, independent of URL normalization.
        script = (
            "const s=require('./server.js');"
            "const probes=['/../package.json','/skills/../../package.json','/a/../../b',"
            "'/skills/human-first-output.md','/index.html','/./index.html'];"
            "console.log(JSON.stringify(probes.map(p=>{"
            "const r=s.resolveInsideRoot(p);"
            "return r===null?null:require('node:path').relative(process.cwd(),r);})));"
            "s.close&&s.close();"
        )
        proc = subprocess.run(
            ["node", "-e", script],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
            env={**os.environ, "PORT": str(free_port()), "HOST": "127.0.0.1"},
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        resolved = json.loads(proc.stdout.strip().splitlines()[-1])
        escaping, inside = resolved[:3], resolved[3:]
        for value in escaping:
            self.assertIsNone(value, f"traversal escaped the root: {value}")
        self.assertEqual(inside, ["skills/human-first-output.md", "index.html", "index.html"])

    def test_hidden_paths_are_not_served(self):
        for path in ("/.taut/github-sync.json", "/.gitignore", "/.env"):
            with self.subTest(path=path):
                status, _, body = self.request(path)
                self.assertNotEqual(status, 200)
                self.assertNotIn(b"commit_sha", body)

    def test_index_shell_still_resolves(self):
        status, hdrs, _ = self.request("/./index.html")
        self.assertEqual(status, 200)
        self.assertIn("text/html", hdrs["Content-Type"])

    # --- config ----------------------------------------------------------

    def test_no_hardcoded_bind_address(self):
        with open(SERVER, encoding="utf-8") as fh:
            source = fh.read()
        for needle in ("localhost", "127.0.0.1"):
            self.assertNotIn(needle, source)
        self.assertIn("process.env.PORT", source)
        self.assertIn("process.env.HOST", source)
        self.assertIn("server.listen(PORT, HOST", source)


if __name__ == "__main__":
    unittest.main()