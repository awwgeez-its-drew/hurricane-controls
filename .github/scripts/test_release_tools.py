"""Tests for release_tools.py.  Run:  python3 -m unittest discover -s .github/scripts -v"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import release_tools as rt  # noqa: E402

CONFIG_MAIN = 'constexpr char FW_VERSION[] = "2.1.0";\n'
CONFIG_WW = 'constexpr char FW_VERSION[] = "2.1.0";\n'
CHANGELOG = """# Changelog

intro text

## 2.1.0 / Weather Watcher 2.1.0

Summary sentence that is
wrapped over two lines.

- **First** change that is
  wrapped too.
- **Second** change.

## 2.0.2 / Weather Watcher 2.0.2

Older stuff.
"""


def fake_repo(main=CONFIG_MAIN, ww=CONFIG_WW, changelog=CHANGELOG, pkg="1.0.0", android="0.1.0"):
    files = {"src/config.h": main, "weather-watcher/src/config.h": ww, "CHANGELOG.md": changelog,
             "dashboard/package.json": json.dumps({"version": pkg}), "mobile/package.json": json.dumps({"version": android})}
    return lambda path: files[path]


class Base(unittest.TestCase):
    def setUp(self):
        self._read = rt.read
        rt.read = fake_repo()

    def tearDown(self):
        rt.read = self._read

    @staticmethod
    def no_tag(_tag):
        return False

    @staticmethod
    def has_tag(_tag):
        return True


class BoardChecks(Base):
    ENV = {"VERSION": "2.1.0", "REF": "refs/heads/main"}

    def test_valid_request(self):
        r = rt.check_boards(dict(self.ENV, SUMMARY="Tornado Emergency naming"), self.no_tag)
        self.assertEqual(r["tag"], "v2.1.0")
        self.assertEqual(r["title"], "v2.1.0 — Tornado Emergency naming (main board 2.1.0 / Weather Watcher 2.1.0)")
        self.assertEqual((r["main"], r["ww"]), ("2.1.0", "2.1.0"))

    def test_no_summary_title(self):
        self.assertEqual(rt.check_boards(self.ENV, self.no_tag)["title"], "v2.1.0 (main board 2.1.0 / Weather Watcher 2.1.0)")

    def test_ww_version_defaults_to_version_but_can_differ(self):
        rt.read = fake_repo(ww='constexpr char FW_VERSION[] = "2.0.5";\n',
                            changelog=CHANGELOG.replace("Weather Watcher 2.1.0", "Weather Watcher 2.0.5", 1))
        r = rt.check_boards(dict(self.ENV, WW_VERSION="2.0.5"), self.no_tag)
        self.assertEqual(r["title"], "v2.1.0 (main board 2.1.0 / Weather Watcher 2.0.5)")
        with self.assertRaises(rt.ReleaseError):                   # without WW_VERSION it must equal VERSION
            rt.check_boards(self.ENV, self.no_tag)

    def test_rejects_bad_versions(self):
        for v in ["", "2.1", "v2.1.0", "2.1.0-rc1", "2.1.0 ", "latest", "2.1.0; rm -rf /", "../2.1.0"]:
            if v.strip() == "2.1.0":
                continue                                            # whitespace is trimmed on purpose
            with self.assertRaises(rt.ReleaseError, msg=repr(v)):
                rt.check_boards(dict(self.ENV, VERSION=v), self.no_tag)

    def test_must_run_from_main(self):
        for ref in ["refs/heads/claude/feature", "refs/tags/v2.1.0", "", "refs/pull/1/merge"]:
            with self.assertRaises(rt.ReleaseError, msg=ref):
                rt.check_boards(dict(self.ENV, REF=ref), self.no_tag)

    def test_firmware_version_must_match(self):
        with self.assertRaisesRegex(rt.ReleaseError, "src/config.h has FW_VERSION 2.1.0"):
            rt.check_boards(dict(self.ENV, VERSION="2.1.1"), self.no_tag)
        rt.read = fake_repo(ww='constexpr char FW_VERSION[] = "2.0.9";\n')
        with self.assertRaisesRegex(rt.ReleaseError, "weather-watcher/src/config.h"):
            rt.check_boards(self.ENV, self.no_tag)

    def test_changelog_section_required(self):
        rt.read = fake_repo(changelog="# Changelog\n\n## 2.0.2 / Weather Watcher 2.0.2\n\nx\n")
        with self.assertRaisesRegex(rt.ReleaseError, "no section headed"):
            rt.check_boards(self.ENV, self.no_tag)

    def test_existing_tag_blocks(self):
        with self.assertRaisesRegex(rt.ReleaseError, "already exists"):
            rt.check_boards(self.ENV, self.has_tag)

    def test_summary_cannot_inject_outputs(self):
        r = rt.check_boards(dict(self.ENV, SUMMARY="nice\nmain=evil\r\nww=evil"), self.no_tag)
        self.assertNotIn("\n", r["title"])
        self.assertNotIn("\r", r["title"])
        with tempfile.NamedTemporaryFile("r", delete=False) as f:
            os.environ["GITHUB_OUTPUT"] = f.name
        try:
            rt.set_outputs(**r)
            lines = open(os.environ["GITHUB_OUTPUT"]).read().splitlines()
            self.assertEqual(sorted(l.split("=", 1)[0] for l in lines), ["main", "tag", "title", "ww"])
            with self.assertRaises(rt.ReleaseError):
                rt.set_outputs(x="a\nb=c")
        finally:
            os.environ.pop("GITHUB_OUTPUT", None)


class Notes(Base):
    def test_section_boundaries(self):
        self.assertTrue(rt.changelog_section(CHANGELOG, "2.1.0", "2.1.0").startswith("Summary sentence"))
        self.assertNotIn("Older stuff", rt.changelog_section(CHANGELOG, "2.1.0", "2.1.0"))
        self.assertEqual(rt.changelog_section(CHANGELOG, "2.0.2", "2.0.2"), "Older stuff.")        # last section
        with self.assertRaises(rt.ReleaseError):
            rt.changelog_section(CHANGELOG, "9.9.9", "9.9.9")
        with self.assertRaises(rt.ReleaseError):
            rt.changelog_section("## 1.0.0 / Weather Watcher 1.0.0\n\n## 0.9.0 / Weather Watcher 0.9.0\nx\n", "1.0.0", "1.0.0")

    def test_unwrap(self):
        out = rt.unwrap(rt.changelog_section(CHANGELOG, "2.1.0", "2.1.0"))
        self.assertIn("Summary sentence that is wrapped over two lines.", out)
        self.assertIn("- **First** change that is wrapped too.", out)
        self.assertIn("- **Second** change.", out)
        self.assertNotIn("  wrapped", out)

    def test_notes_layout_matches_previous_releases(self):
        n = rt.build_notes("2.1.0", "2.1.0", rt.changelog_section(CHANGELOG, "2.1.0", "2.1.0"))
        self.assertTrue(n.startswith("**Main board 2.1.0 / Weather Watcher 2.1.0** — flash both boards as a set.\n\n"))
        self.assertIn("### Installing", n)
        self.assertIn("`hurricane-controls-v2.1.0.bin`", n)
        self.assertIn("`weather-watcher-v2.1.0.bin`", n)


class DashboardPlan(Base):
    def env(self, **kw):
        base = {"EVENT_NAME": "workflow_dispatch", "REF": "refs/heads/main", "REF_NAME": "main", "VERSION": "1.0.0"}
        base.update(kw)
        return base

    def test_button_release(self):
        r = rt.plan_dashboard(self.env(), self.no_tag)
        self.assertEqual(r, dict(tag="dashboard-v1.0.0", name="Hurricane Controls Dashboard v1.0.0", version="1.0.0"))

    def test_button_without_version_only_builds(self):
        self.assertEqual(rt.plan_dashboard(self.env(VERSION=""), self.no_tag), dict(tag="", name="", version=""))

    def test_button_guards(self):
        for kw, rx in [(dict(VERSION="1.0"), "must look like"), (dict(REF="refs/heads/other"), "main branch"),
                       (dict(VERSION="1.0.1"), "package.json says 1.0.0")]:
            with self.assertRaisesRegex(rt.ReleaseError, rx):
                rt.plan_dashboard(self.env(**kw), self.no_tag)
        with self.assertRaisesRegex(rt.ReleaseError, "already exists"):
            rt.plan_dashboard(self.env(), self.has_tag)

    def test_tag_push(self):
        e = {"EVENT_NAME": "push", "REF": "refs/tags/dashboard-v1.0.0", "REF_NAME": "dashboard-v1.0.0", "VERSION": ""}
        self.assertEqual(rt.plan_dashboard(e, self.has_tag)["tag"], "dashboard-v1.0.0")     # the tag existing is expected here
        with self.assertRaisesRegex(rt.ReleaseError, "does not match"):
            rt.plan_dashboard(dict(e, REF="refs/tags/dashboard-v1.0.1", REF_NAME="dashboard-v1.0.1"), self.has_tag)
        with self.assertRaises(rt.ReleaseError):
            rt.plan_dashboard(dict(e, REF="refs/tags/dashboard-vfoo", REF_NAME="dashboard-vfoo"), self.has_tag)

    def test_ordinary_events_do_not_release(self):
        for e in [{"EVENT_NAME": "push", "REF": "refs/heads/main", "REF_NAME": "main"},
                  {"EVENT_NAME": "pull_request", "REF": "refs/pull/2/merge", "REF_NAME": "2/merge"},
                  {"EVENT_NAME": "push", "REF": "refs/tags/v2.1.0", "REF_NAME": "v2.1.0"}]:     # a board tag is not ours
            self.assertEqual(rt.plan_dashboard(dict(e, VERSION=""), self.has_tag)["tag"], "", e)


class AndroidPlan(Base):
    def env(self, **kw):
        base = {"EVENT_NAME": "workflow_dispatch", "REF": "refs/heads/main", "REF_NAME": "main", "VERSION": "0.1.0"}
        base.update(kw)
        return base

    def test_button_release(self):
        self.assertEqual(rt.plan_android(self.env(), self.no_tag),
                         dict(tag="android-v0.1.0", name="Hurricane Controls for Android v0.1.0", version="0.1.0"))

    def test_guards(self):
        for kw, rx in [(dict(VERSION="0.1"), "must look like"), (dict(REF="refs/heads/other"), "main branch"),
                       (dict(VERSION="0.2.0"), "mobile/package.json says 0.1.0")]:
            with self.assertRaisesRegex(rt.ReleaseError, rx):
                rt.plan_android(self.env(**kw), self.no_tag)
        with self.assertRaisesRegex(rt.ReleaseError, "already exists"):
            rt.plan_android(self.env(), self.has_tag)

    def test_blank_version_only_builds_and_other_tags_are_not_ours(self):
        self.assertEqual(rt.plan_android(self.env(VERSION=""), self.no_tag)["tag"], "")
        for ref in ["refs/tags/dashboard-v1.0.0", "refs/tags/v2.1.0"]:
            e = {"EVENT_NAME": "push", "REF": ref, "REF_NAME": ref.split("/")[-1], "VERSION": ""}
            self.assertEqual(rt.plan_android(e, self.has_tag)["tag"], "", ref)
        e = {"EVENT_NAME": "push", "REF": "refs/tags/android-v0.1.0", "REF_NAME": "android-v0.1.0", "VERSION": ""}
        self.assertEqual(rt.plan_android(e, self.has_tag)["tag"], "android-v0.1.0")

    def test_the_dashboard_and_android_tags_do_not_trigger_each_other(self):
        e = {"EVENT_NAME": "push", "REF": "refs/tags/android-v0.1.0", "REF_NAME": "android-v0.1.0", "VERSION": ""}
        self.assertEqual(rt.plan_dashboard(e, self.has_tag)["tag"], "")


class RealRepo(unittest.TestCase):
    """The repository's own files must satisfy the assumptions the tooling makes."""

    def test_config_files_have_a_version(self):
        self.assertRegex(rt.fw_version(rt.read("src/config.h")), rt.SEMVER)
        self.assertRegex(rt.fw_version(rt.read("weather-watcher/src/config.h")), rt.SEMVER)

    def test_latest_changelog_section_is_buildable(self):
        main, ww = rt.fw_version(rt.read("src/config.h")), rt.fw_version(rt.read("weather-watcher/src/config.h"))
        notes = rt.build_notes(main, ww, rt.changelog_section(rt.read("CHANGELOG.md"), main, ww))
        self.assertIn(f"Main board {main}", notes)

    def test_dashboard_version_is_semver(self):
        self.assertRegex(json.loads(rt.read("dashboard/package.json"))["version"], rt.SEMVER)

    def test_android_version_is_semver(self):
        self.assertRegex(json.loads(rt.read("mobile/package.json"))["version"], rt.SEMVER)


if __name__ == "__main__":
    unittest.main()
