#!/usr/bin/env python3
"""Helpers for the release workflows (.github/workflows/boards-release.yml and
dashboard.yml). Standard library only, so it runs on any runner and is unit-tested
by .github/scripts/test_release_tools.py.

Everything that decides "is this release request sane?" lives here rather than inline
in YAML: workflow inputs arrive through environment variables (never interpolated into
shell), are validated here, and a bad request fails *before* any build starts.

Subcommands (inputs come from the environment):
  check-boards      VERSION [WW_VERSION] [SUMMARY] REF  -> validates, sets step outputs
  notes-boards      MAIN_VERSION WW_VERSION OUT         -> writes the release notes (markdown)
  plan-dashboard    EVENT_NAME REF REF_NAME VERSION     -> decides whether to publish the Windows app
  plan-android      EVENT_NAME REF REF_NAME VERSION     -> decides whether to publish the Android app
"""
import json
import os
import re
import subprocess
import sys

SEMVER = re.compile(r"^\d+\.\d+\.\d+$")
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MAIN_BRANCH_REF = "refs/heads/main"


class ReleaseError(Exception):
    """A release request that must not proceed; the message is shown to the user."""


# ── small helpers ───────────────────────────────────────────────────────────
def read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8") as f:
        return f.read()


def fw_version(config_h):
    m = re.search(r'FW_VERSION\[\]\s*=\s*"([^"]+)"', config_h)
    if not m:
        raise ReleaseError("could not find FW_VERSION in a config.h")
    return m.group(1)


def tag_exists(tag):
    """True if the tag is already on the remote (so a release would collide with it)."""
    out = subprocess.run(["git", "ls-remote", "--tags", "origin", f"refs/tags/{tag}"],
                         cwd=ROOT, capture_output=True, text=True)
    if out.returncode != 0:
        raise ReleaseError(f"could not check existing tags: {out.stderr.strip()}")
    return bool(out.stdout.strip())


def set_outputs(**kv):
    """Write step outputs ($GITHUB_OUTPUT) and echo them for the log."""
    path = os.environ.get("GITHUB_OUTPUT")
    for k, v in kv.items():
        if "\n" in str(v) or "\r" in str(v):      # would let a value inject extra outputs
            raise ReleaseError(f"refusing to write output {k!r}: value contains a line break")
        line = f"{k}={v}"
        print(line)
        if path:
            with open(path, "a", encoding="utf-8") as f:
                f.write(line + "\n")


def require_semver(label, value):
    if not SEMVER.match(value or ""):
        raise ReleaseError(f"{label} must look like 2.1.0 (digits.digits.digits), got {value!r}")


# ── boards ──────────────────────────────────────────────────────────────────
def changelog_section(changelog, main, ww):
    """The CHANGELOG body under '## <main> / Weather Watcher <ww>', heading excluded."""
    heading = f"## {main} / Weather Watcher {ww}"
    m = re.search(r"(?m)^" + re.escape(heading) + r"[ \t]*$", changelog)
    if not m:
        raise ReleaseError(f"CHANGELOG.md has no section headed '{heading}'. Add one before releasing.")
    rest = changelog[m.end():]
    nxt = re.search(r"(?m)^## ", rest)
    body = (rest[:nxt.start()] if nxt else rest).strip("\n")
    if not body.strip():
        raise ReleaseError(f"the CHANGELOG.md section '{heading}' is empty")
    return body


def unwrap(section):
    """Join the hard-wrapped lines of each paragraph / bullet into one line, as in
    earlier release notes. Blank lines separate paragraphs; '- ' starts a bullet."""
    out, cur = [], None
    for ln in section.split("\n"):
        if ln.startswith("- "):
            if cur is not None:
                out.append(cur)
            cur = ln.rstrip()
        elif ln.strip() == "":
            if cur is not None:
                out.append(cur)
                cur = None
            out.append("")
        else:
            cur = (cur + " " + ln.strip()) if cur is not None else ln.strip()
    if cur is not None:
        out.append(cur)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def build_notes(main, ww, section):
    return (
        f"**Main board {main} / Weather Watcher {ww}** — flash both boards as a set.\n\n"
        f"{unwrap(section)}\n\n"
        "### Installing\n\n"
        f"- **Hurricane Controls:** upload `hurricane-controls-v{main}.bin` from Settings › Firmware "
        "(siren idle, TEST MODE off).\n"
        f"- **Weather Watcher:** upload `weather-watcher-v{ww}.bin` from its Settings › Firmware.\n\n"
        "Both are the `firmware.bin` OTA images from `.pio/build/esp32dev/`.\n"
    )


def check_boards(env, exists=tag_exists):
    version = (env.get("VERSION") or "").strip()
    ww = (env.get("WW_VERSION") or "").strip() or version
    summary = " ".join((env.get("SUMMARY") or "").split())
    ref = env.get("REF") or ""
    require_semver("version", version)
    require_semver("ww_version", ww)
    if ref != MAIN_BRANCH_REF:
        raise ReleaseError(f"run this workflow from the main branch (it was started from {ref or 'unknown'}); "
                           "releases must be built from merged code")
    main_fw = fw_version(read("src/config.h"))
    ww_fw = fw_version(read("weather-watcher/src/config.h"))
    if main_fw != version:
        raise ReleaseError(f"src/config.h has FW_VERSION {main_fw} but you asked for {version}. "
                           "Bump the firmware version (and CHANGELOG) in a merged PR first.")
    if ww_fw != ww:
        raise ReleaseError(f"weather-watcher/src/config.h has FW_VERSION {ww_fw} but you asked for {ww}.")
    changelog_section(read("CHANGELOG.md"), version, ww)           # raises if the section is missing
    tag = f"v{version}"
    if exists(tag):
        raise ReleaseError(f"the tag {tag} already exists. Pick a new version, or delete the old tag/release first.")
    title = f"{tag}" + (f" — {summary}" if summary else "") + f" (main board {version} / Weather Watcher {ww})"
    return dict(main=version, ww=ww, tag=tag, title=title)


# ── apps (Windows dashboard, Android app) ───────────────────────────────────
def plan_app(env, exists, tag_prefix, pkg_path, product):
    """Decide whether this run publishes a release of an app. Returns tag/name/version ('' = just build).

    A release is published by (a) pushing a tag '<tag_prefix><version>', or (b) running the workflow by hand
    with a version. Either way the version must equal the one in the app's package.json, because the build
    (and the file names) come from it.
    """
    event = env.get("EVENT_NAME") or ""
    ref = env.get("REF") or ""
    ref_name = env.get("REF_NAME") or ""
    version = (env.get("VERSION") or "").strip()
    pkg = json.loads(read(pkg_path))["version"]
    none = dict(tag="", name="", version="")

    if event == "push" and ref.startswith("refs/tags/" + tag_prefix):
        v = ref_name[len(tag_prefix):]
        require_semver("the tag version", v)
        if v != pkg:
            raise ReleaseError(f"tag {ref_name} does not match {pkg_path} version {pkg}. The files are named from "
                               f"it, so bump it first (or tag {tag_prefix}{pkg}).")
        return dict(tag=ref_name, name=f"{product} v{v}", version=v)

    if event == "workflow_dispatch" and version:
        require_semver("version", version)
        if ref != MAIN_BRANCH_REF:
            raise ReleaseError(f"run this workflow from the main branch (started from {ref or 'unknown'}) to publish a release")
        if version != pkg:
            raise ReleaseError(f"you asked for {version} but {pkg_path} says {pkg}. "
                               "Bump the version in a merged PR first, so the files and the tag agree.")
        tag = f"{tag_prefix}{version}"
        if exists(tag):
            raise ReleaseError(f"the tag {tag} already exists. Pick a new version, or delete the old tag/release first.")
        return dict(tag=tag, name=f"{product} v{version}", version=version)

    return none


def plan_dashboard(env, exists=tag_exists):
    return plan_app(env, exists, "dashboard-v", "dashboard/package.json", "Hurricane Controls Dashboard")


def plan_android(env, exists=tag_exists):
    return plan_app(env, exists, "android-v", "mobile/package.json", "Hurricane Controls for Android")


# ── command line ────────────────────────────────────────────────────────────
def main(argv):
    cmd = argv[1] if len(argv) > 1 else ""
    try:
        if cmd == "check-boards":
            set_outputs(**check_boards(os.environ))
        elif cmd == "notes-boards":
            main_v, ww_v, out = argv[2], argv[3], argv[4]
            notes = build_notes(main_v, ww_v, changelog_section(read("CHANGELOG.md"), main_v, ww_v))
            with open(out, "w", encoding="utf-8") as f:
                f.write(notes)
            print(f"wrote {out} ({len(notes)} bytes)")
        elif cmd == "plan-dashboard":
            set_outputs(**plan_dashboard(os.environ))
        elif cmd == "plan-android":
            set_outputs(**plan_android(os.environ))
        else:
            print(__doc__)
            return 2
    except ReleaseError as e:
        print(f"::error::{e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
