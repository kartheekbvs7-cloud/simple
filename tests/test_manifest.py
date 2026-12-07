"""Verifies skills/manifest.json and skills/compact.json against the skill files.

The test regenerates both digests with `node scripts/build-manifest.mjs` first, so a
stale manifest (a skill edited without a rebuild) always fails. If node is missing the
regeneration step is skipped and the committed JSON is validated as-is.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKILLS_DIR = os.path.join(ROOT, "skills")
MANIFEST = os.path.join(SKILLS_DIR, "manifest.json")
COMPACT = os.path.join(SKILLS_DIR, "compact.json")
BUILDER = os.path.join(ROOT, "scripts", "build-manifest.mjs")

MANIFEST_FIELDS = {
    "id", "name", "version", "appliesTo", "tags", "tokens", "file", "sha256", "updated",
}
COMPACT_FIELDS = MANIFEST_FIELDS | {"summary"}
SEMVER = re.compile(r"^\d+\.\d+\.\d+$")
HEX64 = re.compile(r"^[0-9a-f]{64}$")
ISO = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")


def regenerate():
    node = shutil.which("node")
    if node is None:
        return False
    subprocess.run([node, BUILDER], cwd=ROOT, check=True, capture_output=True)
    return True


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def skill_files():
    return sorted(
        os.path.join(SKILLS_DIR, name)
        for name in os.listdir(SKILLS_DIR)
        if name.endswith(".md")
    )


def frontmatter(raw):
    fields = {}
    head = raw.decode("utf-8").split("\n---\n", 1)[0].splitlines()[1:]
    for line in head:
        if ":" in line:
            key, _, value = line.partition(":")
            fields[key.strip()] = value.strip()
    return fields


class ManifestTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.regenerated = regenerate()
        cls.manifest = load(MANIFEST)
        cls.compact = load(COMPACT)

    def test_builder_ran(self):
        self.assertTrue(self.regenerated, "node not found; could not verify digests are fresh")

    def test_top_level_fields(self):
        for name, doc in (("manifest.json", self.manifest), ("compact.json", self.compact)):
            with self.subTest(doc=name):
                self.assertEqual(doc["name"], "agent-skills")
                self.assertRegex(doc["version"], SEMVER)
                self.assertRegex(doc["updatedAt"], ISO)
                self.assertIsInstance(doc["skills"], list)
                self.assertTrue(doc["skills"])

    def test_formats(self):
        self.assertEqual(self.manifest["format"], "agent-skills/1")
        self.assertEqual(self.compact["format"], "agent-skills/compact/1")

    def test_entry_shape(self):
        for entry in self.manifest["skills"]:
            with self.subTest(skill=entry.get("id")):
                self.assertEqual(set(entry), MANIFEST_FIELDS)
        for entry in self.compact["skills"]:
            with self.subTest(skill=entry.get("id")):
                self.assertEqual(set(entry), COMPACT_FIELDS)

    def test_entries_are_valid(self):
        for doc in (self.manifest, self.compact):
            for entry in doc["skills"]:
                with self.subTest(skill=entry["id"]):
                    self.assertRegex(entry["id"], r"^[a-z0-9]+(-[a-z0-9]+)*$")
                    self.assertRegex(entry["version"], SEMVER)
                    self.assertRegex(entry["sha256"], HEX64)
                    self.assertRegex(entry["updated"], r"^\d{4}-\d{2}-\d{2}$")
                    self.assertIsInstance(entry["appliesTo"], list)
                    self.assertTrue(entry["appliesTo"])
                    self.assertIsInstance(entry["tags"], list)
                    self.assertTrue(entry["tags"])
                    self.assertGreater(entry["tokens"], 0)

    def test_manifest_has_no_body(self):
        for entry in self.manifest["skills"]:
            self.assertNotIn("summary", entry)
            self.assertNotIn("body", entry)

    def test_compact_has_summary_only(self):
        for entry in self.compact["skills"]:
            self.assertIn("summary", entry)
            self.assertNotIn("body", entry)
            self.assertLessEqual(len(entry["summary"]), 140)

    def test_ordering_is_deterministic_by_id(self):
        for doc in (self.manifest, self.compact):
            ids = [entry["id"] for entry in doc["skills"]]
            self.assertEqual(ids, sorted(ids))

    def test_covers_every_skill_file(self):
        expected = {os.path.basename(path)[:-3] for path in skill_files()}
        self.assertEqual({entry["id"] for entry in self.manifest["skills"]}, expected)
        self.assertEqual(
            {entry["id"] for entry in self.compact["skills"]},
            {entry["id"] for entry in self.manifest["skills"]},
        )

    def test_sha256_and_metadata_match_file_bytes(self):
        for entry in self.manifest["skills"]:
            with self.subTest(skill=entry["id"]):
                self.assertEqual(entry["file"], "skills/" + entry["id"] + ".md")
                path = os.path.join(ROOT, entry["file"])
                self.assertTrue(os.path.isfile(path), entry["file"])
                with open(path, "rb") as fh:
                    raw = fh.read()
                self.assertEqual(hashlib.sha256(raw).hexdigest(), entry["sha256"])

                fields = frontmatter(raw)
                self.assertEqual(entry["name"], fields["name"])
                self.assertEqual(entry["version"], fields["version"])
                self.assertEqual(entry["tokens"], int(fields["tokens"]))
                self.assertEqual(entry["updated"], fields["updated"])
                self.assertEqual(
                    entry["appliesTo"],
                    [item.strip() for item in fields["appliesTo"].strip("[]").split(",")],
                )

    def test_regeneration_is_stable(self):
        with open(MANIFEST, "rb") as fh:
            before_manifest = fh.read()
        with open(COMPACT, "rb") as fh:
            before_compact = fh.read()
        regenerate()
        with open(MANIFEST, "rb") as fh:
            self.assertEqual(fh.read(), before_manifest, "manifest.json is not deterministic")
        with open(COMPACT, "rb") as fh:
            self.assertEqual(fh.read(), before_compact, "compact.json is not deterministic")

    def test_compact_is_smaller_than_all_skill_bodies(self):
        total_bodies = sum(os.path.getsize(path) for path in skill_files())
        self.assertLess(os.path.getsize(COMPACT), total_bodies)


if __name__ == "__main__":
    unittest.main()