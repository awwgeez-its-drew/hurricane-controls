# Hurricane Controls for Android

The Windows dashboard's phone twin: control the siren controller **and** the Weather Watcher from
your pocket, and get the Weather Watcher's ntfy alerts as phone notifications. It reuses the
dashboard's interface (the same screens, the same safety behaviour) wrapped as an Android app with
[Capacitor](https://capacitorjs.com), and talks to the boards' existing web API: **no firmware changes**.

Requires **Android 13 or newer**. Not on Google Play: you install the APK from the
[Releases page](https://github.com/awwgeez-its-drew/hurricane-controls/releases) (tags `android-v*`).

## What it does

| | |
|---|---|
| **Overview** | live siren state, a colour-coded banner of active warnings and watches, hold-to-confirm WAIL / ATTACK / FAST WAIL, animated sound waves while it runs |
| **Siren / Weather** | MANUAL (press and hold), Growl test, panel lock, TEST MODE, run log, alert history, every setting including the Weather Watcher's notification (ntfy) priorities |
| **STOP** | a full-width bar pinned to the bottom of every screen; never disabled and never needs the unlock |
| **Unlock** | fingerprint, face or screen lock before starting the siren or changing settings; one unlock lasts 5 minutes, or until the app goes to the background. A command pressed while locked is not sent: unlock, then press it again |
| **Phone alerts** | Setup page: receive your ntfy topic's notifications on this phone, with priority and emoji |

Left to the Windows app and the boards' own pages: firmware updates, CSV export.

## Phone alerts (ntfy)

The Weather Watcher already sends ntfy pushes (Settings → Push notifications). Turn on **Phone alerts** on the
Setup page, press **Fill from Weather Watcher** (it copies the server and topic), then **Save**.

- The app keeps one small connection to your ntfy topic in a background service. Android therefore shows a
  permanent, silent **"Listening for alerts"** notification: that is how Android allows an app to keep listening.
- Allow notifications when asked, and press **Allow in background** so Android doesn't stop it to save battery.
- Priorities map to Android channels you can tune in Settings → Apps → Hurricane Controls → Notifications:
  5 *urgent* (alarm sound and vibration, counts as an alarm for Do Not Disturb), 4 *high* (pop-up), 3 *normal*,
  2 *low*, 1 *minimal*.
- After a drop in connection the app asks the server for what it missed (ntfy.sh keeps messages about 12 hours).
- A protected topic needs an access token, entered on the card and stored encrypted (Android Keystore).
- **Backup:** ntfy.sh can't push to third-party apps through Google's push system, so this receiver is a bit less
  dependable than the official ntfy app (phone makers sometimes stop background apps). The card has an **Open in
  the ntfy app** button that subscribes the official app to the same topic; keeping both is a good idea. This is
  an extra layer, not a replacement for outdoor sirens, NOAA Weather Radio or Wireless Emergency Alerts.

## Connecting to the boards

Both boards must be reachable from the phone's Wi-Fi. The first launch opens **Setup** pre-filled with the factory
defaults (`hurricane.local` / `Siren123!`, `weather-watcher.local` / `Weather123!`); press **Save & connect**,
then change the passwords. **If a `.local` name doesn't connect, use the board's IP address** (Android doesn't
always resolve `.local` names; give each board a fixed address in your router). To control the boards away from
home you need a VPN into your home network; the boards are plain HTTP and should not be put on the internet.

## Build and test

```bash
cd mobile
npm ci
npm test              # phone client + bridge against the mock boards
npm run test:java     # the alert receiver's parsing/decision logic, plain JDK
npm run test:ui       # the real built UI in a phone-sized window (Linux: needs xvfb)
npm run sync          # build the web app and copy it into android/
cd android && ./gradlew assembleDebug      # needs JDK 21 and the Android SDK
```

CI (`.github/workflows/android.yml`) does all of this on every push and attaches a debug-signed APK to the run.

What the tests cannot cover: the real Android pieces (biometric prompt, the background service, notification
channels, the battery dialog). Those are compiled in CI but must be tried on a phone.

## Releasing (needs a signing key, once)

Android only updates an app signed with the same key, so the release APK is signed with a key you keep.
Create it once with the helper script (Windows, PowerShell). It installs Java if needed, asks you for a password,
creates the key, prints its fingerprint and saves the four repository secrets for you:

```powershell
powershell -ExecutionPolicy Bypass -File .\mobile\scripts\make-signing-key.ps1
```

It uses the GitHub command-line tool (`gh`, signed in with `gh auth login`) to save the secrets; without it the
script puts the keystore text on your clipboard and walks you through pasting it at
**Settings → Secrets and variables → Actions**. It refuses to overwrite an existing keystore and never prints the
password. Try `-DryRun` first to see what it would do. The secrets are `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`hurricane`) and `ANDROID_KEY_PASSWORD`.

Prefer to do it by hand?

```bash
keytool -genkeypair -v -keystore hurricane-release.keystore -alias hurricane -storetype PKCS12 \
        -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 hurricane-release.keystore        # macOS: base64 -i hurricane-release.keystore
```

and add the four secrets yourself (use the same password for the store and the key).
**Back the keystore file up somewhere safe**: if it is lost, everyone has to uninstall and reinstall.

Then bump `version` in `mobile/package.json`, merge, and run **Actions → Android → Run workflow** with that
version. See [`docs/releasing.md`](../docs/releasing.md). Without the secrets the release is refused (it never
publishes a debug-signed file).

## Layout

```
src/hc.js            the phone-side bridge: the same `window.hc` the Windows app's main process provides
src/board-client.js  session / lockout / polling logic for one board (twin of dashboard/lib/board-client.js)
src/ntfy-card.js     the Phone alerts card (UI only)
src/mobile.css       phone layout (tab bar, one column, no scroll bars)
android/             the native project; app/src/main/java/.../Ntfy*.java is the alert receiver
test/                protocol tests, a phone-sized UI test harness
android-tests/       plain-JDK tests for the receiver's logic
```

The interface itself lives in `dashboard/renderer/` and is shared with the Windows app, so a screen change there
shows up in both.
