# Releasing

Both releases are started from the **Actions** tab on GitHub (no command line needed), and
both refuse to run if the request doesn't match the code, so a wrong click can't publish the
wrong thing. The checks live in `.github/scripts/release_tools.py` and are unit-tested in CI.

## Windows dashboard (`dashboard-v<version>`)

1. In a PR, set `"version"` in `dashboard/package.json` (the installer files are named from it).
   Merge it.
2. **Actions > Dashboard > Run workflow**, from `main`. Type the same version, e.g. `1.0.1`.
   Tick **draft** if you want to review before it goes public.
3. It runs the tests, builds the installer and portable `.exe`, creates the tag
   `dashboard-v<version>` and publishes the release with `dashboard/RELEASE_NOTES.md` and a
   `SHA256SUMS.txt`.

The installer's wizard images (`dashboard/build/*.bmp`) and the notification sounds
(`dashboard/sounds/*.wav`) are committed files; see the dashboard README to regenerate them.

Leaving the version blank just rebuilds the installer as a downloadable workflow artifact.
Pushing a `dashboard-v<version>` tag by hand does the same as the button.

## Android app (`android-v<version>`)

One-time setup: create the signing key and add four repository secrets, as described in
[`mobile/README.md`](../mobile/README.md#releasing-needs-a-signing-key-once). Without them the workflow
**refuses** to release (it never publishes a debug-signed APK).

1. In a PR, set `"version"` in `mobile/package.json`. Merge it.
2. **Actions > Android > Run workflow**, from `main`, and type the same version, e.g. `0.1.0`
   (tick **draft** to review first). It tests, builds a signed APK, verifies the signature, creates the tag
   `android-v<version>` and publishes the release with `mobile/RELEASE_NOTES.md` and a `SHA256SUMS.txt`.

Every push/PR also attaches a debug-signed APK to the workflow run, for trying changes on a phone.

## Boards (`v<version>`)

1. In a PR, bump `FW_VERSION` in `src/config.h` and `weather-watcher/src/config.h`, and add a
   `## <version> / Weather Watcher <version>` section to `CHANGELOG.md`. Merge it.
2. **Actions > Release boards > Run workflow**, from `main`. Type the version (and the Weather
   Watcher version only if it differs). The summary is optional; it goes in the release title.
3. It builds both firmware images, checks they look like real OTA images, and creates a
   **draft** release with `hurricane-controls-v<version>.bin`, `weather-watcher-v<version>.bin`,
   `SHA256SUMS.txt` and notes built from the CHANGELOG section.
4. Open the draft, read it, and press **Publish**. The `v<version>` tag is created at that
   moment, on the commit that was built.

## What the workflows will refuse

- not run from `main`; a version that isn't `digits.digits.digits`
- a version that doesn't equal what's in the code (`FW_VERSION` / `package.json`)
- a tag that already exists; a missing or empty CHANGELOG section
