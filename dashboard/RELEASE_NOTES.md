**Hurricane Controls Dashboard v1.5**, an update to the Windows desktop app that controls the siren controller **and** the Weather Watcher from one window. It uses the boards' existing web API, so **no firmware changes are needed**.

### What's new in 1.5
- **Locks when you put it away:** minimising the window or closing it to the tray now locks the controls, so the next protected action asks for Windows sign-in again. Signing in still carries out the action you pressed.
- **Quieter tray notice:** the "still running in the tray" notification no longer plays a sound.
- No firmware changes are needed for these.

### Earlier: 1.4
- **Faster polling during watches and warnings:** optional, off until switched on, on **Weather Watcher → NWS polling**, next to the normal interval. The Weather Watcher status shows the rate in force.
- **Failed polls before notifying:** now adjustable (1-20, default 3).
- These need board firmware **2.2.0**, which also adds status-LED patterns for faults, watches and warnings.

### Earlier: 1.3
- **App Settings tab:** a new gear-icon tab at the bottom of the left column holds everything that belongs to the Windows app rather than a board: **Notifications**, **Sounds**, **Windows sign-in** (Security) and **Updates**. Connections & System now holds only the board settings.
- **Notification sounds:** choose a sound for each kind of notification (siren started/stopped, weather alerts, board offline/online, problems) from a small set that ships with the app, use **your own** `.wav`, `.mp3` or `.ogg` file (up to 5 MB; the app keeps its own copy), keep the normal Windows sound, or turn a sound off. There is a **Preview** button for each, and a volume slider.
- **Branded installer:** the setup and uninstall wizards now carry the Hurricane Siren artwork and show the MIT licence page, instead of the generic installer images.

**Upgrading:** install over the old version (or run the portable file); your saved connections and notification settings are kept. The app's built-in update check will also offer it. New sound settings start with the defaults (Siren, Alert, Link, Caution at 80% volume): turn any of them to "Windows default" to keep the old behaviour.

### Earlier: 1.2
- **PDS label:** alerts that NWS marks "Particularly Dangerous Situation" now show a **PDS** pill next to the alert, in addition to its damage tag, never instead of it (needs board firmware 2.1.1).

### What it does
- **Overview:** live siren state, timers and relays; a colour-coded banner of active warnings and watches; large hold-to-confirm WAIL / ATTACK / FAST WAIL buttons with waveform icons; an always-on full-width **STOP** bar on every page; animated sound waves from the siren while it runs.
- **Siren Controller:** press-and-hold MANUAL, Growl test, panel-control lock, TEST MODE with per-component buttons, run log + CSV export, and every setting.
- **Weather Watcher:** alert status and history, the siren response for each alert type, location and polling, ntfy push settings, alert-log CSV export. A catastrophic tornado warning is shown as **Tornado Emergency**.
- **Both boards:** connection manager, firmware (OTA) upload, restart, password / Wi-Fi / hostname changes.
- **App Settings:** system notifications (with per-event sounds), Windows sign-in, update check.
- **Windows sign-in** (Windows Hello PIN / fingerprint / face, or your password) before starting the siren or changing settings; unlocks for 5 minutes, or until the window is minimised or closed to the tray. STOP never needs it.

### Install
- `HurricaneDashboard-Setup-*.exe`: installer. `HurricaneDashboard-Portable-*.exe`: runs without installing.
- First launch opens **Connections** pre-filled with the factory defaults (`hurricane.local` / `Siren123!` and `weather-watcher.local` / `Weather123!`). Nothing is saved or sent until you press **Save & connect**; change the passwords afterwards.
- Requires Windows 10/11 (64-bit) and the boards on the same network.
- The app is **not code-signed**, so Windows SmartScreen may warn about an unknown publisher ("More info", then "Run anyway"). `SHA256SUMS.txt` lists the checksums of the files.

### Safety
This app is not a safety device; keep your independent hardware E-stop. Start modes need a deliberate hold, MANUAL and component test run only while held (the board's own failsafe switches them off if the app loses contact), and STOP is sent immediately and never queued. Automated tests run against simulated boards, so **do a bench check on real hardware with the siren safely unpowered** before relying on it. See the [dashboard README](https://github.com/awwgeez-its-drew/hurricane-controls/blob/main/dashboard/README.md).
