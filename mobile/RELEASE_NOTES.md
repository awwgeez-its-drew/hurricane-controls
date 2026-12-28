**Hurricane Controls for Android 0.4.0**: control the siren controller **and** the Weather Watcher from your phone, and get the Weather Watcher's ntfy alerts as notifications. It uses the boards' existing web API, so **no firmware changes are needed**. Requires **Android 13 or newer**.

### What's new in 0.4.0
- **A command pressed while locked is not sent:** you are asked to unlock, and then you press the command again. This stops a quick face unlock from starting something you did not mean to.
- **Locks in the background:** leaving the app locks the controls straight away.
- No firmware changes are needed for these.

### Earlier: 0.3.0
- **Faster polling during watches and warnings:** optional, off until switched on, on **Weather Watcher → NWS polling**, next to the normal interval. The Weather Watcher status shows the rate in force.
- **Failed polls before notifying:** now adjustable (1-20, default 3).
- These need board firmware **2.2.0**, which also adds status-LED patterns for faults, watches and warnings.

### Earlier: 0.2.0
- **PDS label:** alerts that NWS marks "Particularly Dangerous Situation" (watches and warnings) now show a **PDS** pill next to the alert, in addition to its damage tag (CATASTROPHIC / CONSIDERABLE / DESTRUCTIVE), never instead of it. Needs board firmware **2.1.1** to show the label (older firmware simply shows no pill). ntfy alerts from the 2.1.1 Weather Watcher also say PDS in their text.
- Includes everything from 0.1.1 (siren-horn notification icon, "Hurricane Siren" title, credits line).

**Upgrading:** install the new APK over the old one; your connections and settings are kept (same signing key). If you installed a test (debug) build instead, uninstall it first.

### What it does
- **Overview:** live siren state, a colour-coded banner of active warnings and watches, hold-to-confirm WAIL / ATTACK / FAST WAIL, and an always-on full-width **STOP** bar on every screen.
- **Siren and Weather pages:** press-and-hold MANUAL, Growl test, panel lock, TEST MODE, run log, alert history and the settings (including the Weather Watcher's notification priorities).
- **Fingerprint / face / screen-lock** before starting the siren or changing settings; one unlock lasts 5 minutes or until the app goes to the background. A command pressed while locked must be pressed again after unlocking. STOP never needs it.
- **Phone alerts:** shows your ntfy topic's notifications on the phone, even when the app is closed.

### Install
1. Download `HurricaneControls-*.apk` below on your phone and open it. Android will ask you to allow installing from this source, and Play Protect may warn about an unrecognised app: this app isn't on Google Play. `SHA256SUMS.txt` lists the file's checksum.
2. Open the app. The first screen is pre-filled with the factory defaults (`hurricane.local` / `Siren123!` and `weather-watcher.local` / `Weather123!`); press **Save & connect** and change the passwords. **If a `.local` name doesn't connect, use the board's IP address.**
3. For alerts: on **Setup → Phone alerts** press **Fill from Weather Watcher**, **Save**, allow notifications, and press **Allow in background**.

### Things to know
- Phone alerts keep a small background connection open, so Android shows a permanent "Listening for alerts" notification. It is less dependable than the official ntfy app (which uses Google push); the card has an **Open in the ntfy app** button, and keeping both is a good idea. This is an extra layer, not a replacement for outdoor sirens, NOAA Weather Radio or Wireless Emergency Alerts.
- Firmware updates and CSV export are not in the phone app; use the Windows app or the boards' own pages.
- To control the boards away from home you need a VPN into your home network. The boards use plain HTTP.

### Safety
This app is not a safety device; keep your independent hardware E-stop. Start modes need a deliberate hold, MANUAL runs only while held (the board's own failsafe stops it if the phone loses contact), and STOP is sent immediately and never queued. Automated tests run against simulated boards, so **do a bench check with the siren safely unpowered**, and confirm that notifications arrive on your phone, before relying on it. See the [app README](https://github.com/awwgeez-its-drew/hurricane-controls/blob/main/mobile/README.md).
