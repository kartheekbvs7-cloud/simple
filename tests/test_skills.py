"""Guards the skill files: frontmatter shape, size budget, required sections."""
import os
import re
import unittest

SKILLS = [
    "human-first-output",
    "token-lean-reasoning",
    "frontend-integration",
    "backend-integration",
    "universal-integration",
]
ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills")


def load(skill_id):
    with open(os.path.join(ROOT, skill_id + ".md"), encoding="utf-8") as fh:
        return fh.read()


def frontmatter(text):
    assert text.startswith("---\n"), "must start with YAML frontmatter"
    end = text.index("\n---\n", 4)
    return text[4:end], text[end + 5:]


class SkillFileTests(unittest.TestCase):
    def test_file_exists(self):
        for skill_id in SKILLS:
            with self.subTest(skill_id=skill_id):
                self.assertTrue(os.path.isfile(os.path.join(ROOT, skill_id + ".md")))

    def test_frontmatter(self):
        for skill_id in SKILLS:
            with self.subTest(skill_id=skill_id):
                raw, body = frontmatter(load(skill_id))
                fields = {}
                for line in raw.splitlines():
                    if not line.strip():
                        continue
                    key, _, value = line.partition(":")
                    fields[key.strip()] = value.strip()

                for key in ("id", "name", "version", "appliesTo", "tags", "tokens", "updated", "summary"):
                    self.assertIn(key, fields, "missing " + key)

                self.assertEqual(fields["id"], skill_id, "id must match filename")
                self.assertRegex(fields["id"], r"^[a-z0-9]+(-[a-z0-9]+)*$")
                self.assertRegex(fields["version"], r"^\d+\.\d+\.\d+$")
                self.assertTrue(fields["appliesTo"].startswith("[") and fields["appliesTo"].endswith("]"))
                self.assertTrue(fields["tags"].startswith("[") and fields["tags"].endswith("]"))
                self.assertGreater(int(fields["tokens"]), 0)
                self.assertRegex(fields["updated"], r"^\d{4}-\d{2}-\d{2}$")
                self.assertLessEqual(len(fields["summary"]), 140, "summary too long")
                self.assertTrue(body.strip(), "body empty")

    def test_body_sections(self):
        for skill_id in SKILLS:
            with self.subTest(skill_id=skill_id):
                _, body = frontmatter(load(skill_id))
                for heading in ("## Purpose", "## When to use", "## Rules",
                                "## Output contract", "## Anti-patterns"):
                    self.assertIn(heading, body, "missing " + heading)

    def test_body_word_count(self):
        for skill_id in SKILLS:
            with self.subTest(skill_id=skill_id):
                _, body = frontmatter(load(skill_id))
                words = len(body.split())
                self.assertGreaterEqual(words, 100, "%s too short: %d" % (skill_id, words))
                self.assertLessEqual(words, 260, "%s too long: %d" % (skill_id, words))

    def test_numbered_rules(self):
        for skill_id in SKILLS:
            with self.subTest(skill_id=skill_id):
                _, body = frontmatter(load(skill_id))
                rules = body.split("## Rules", 1)[1].split("##", 1)[0]
                for n in range(1, 11):
                    self.assertRegex(rules, r"(?m)^%d\. " % n)

    def test_no_marketing(self):
        banned = ("seamless", "revolutionary", "cutting-edge", "best-in-class")
        for skill_id in SKILLS:
            with self.subTest(skill_id=skill_id):
                for line in frontmatter(load(skill_id))[1].lower().splitlines():
                    hit = [word for word in banned if word in line]
                    if not hit:
                        continue
                    self.assertIn("no ", line, "%s uses marketing word %s" % (skill_id, hit))

    def test_frontend_requirements(self):
        text = load("frontend-integration")
        for needle in ("0.0.0.0", "PORT", "HOST"):
            self.assertIn(needle, text)

    def test_backend_requirements(self):
        text = load("backend-integration")
        for needle in ("/health", "CORS", "ETag", "304", "SIGTERM", ".."):
            self.assertIn(needle, text)

    def test_universal_requires_manifest(self):
        text = load("universal-integration")
        for needle in ("/manifest.json", "/compact.json", "sha256", "304"):
            self.assertIn(needle, text)


if __name__ == "__main__":
    unittest.main(verbosity=2)