**Hurricane Controls Dashboard v1.2**, an update to the Windows desktop app that controls the siren controller **and** the Weather Watcher from one window. It uses the boards' existing web API, so **no firmware changes are needed**.

### What's new in 1.2
- **PDS label:** alerts that NWS marks "Particularly Dangerous Situation" (watches and warnings) now show a **PDS** pill next to the alert, in addition to its damage tag (CATASTROPHIC / CONSIDERABLE / DESTRUCTIVE), never instead of it. Notifications for those alerts say so too, e.g. "New alert: PDS Tornado Watch". Needs board firmware **2.1.1** to show the label (older firmware simply shows no pill).
- Works with the 2.1.1 board fixes (scheduled status at the right local time); no other changes.

**Upgrading from 1.1:** install over the old version (or run the portable file); your saved connections and notification settings are kept. The app's built-in update check will also offer it.

### What it does
- **Overview:** live siren state, timers and relays; a colour-coded banner of active warnings and watches; large hold-to-confirm WAIL / ATTACK / FAST WAIL buttons with waveform icons; an always-on full-width **STOP** bar on every page; animated sound waves from the siren while it runs.
- **Siren Controller:** press-and-hold MANUAL, Growl test, panel-control lock, TEST MODE with per-component buttons, run log + CSV export, and every setting.
- **Weather Watcher:** alert status and history, the siren response for each alert type, location and polling, ntfy push settings, alert-log CSV export. A catastrophic tornado warning is shown as **Tornado Emergency**.
- **Both boards:** connection manager, firmware (OTA) upload, restart, password / Wi-Fi / hostname changes.
- **Windows sign-in** (Windows Hello PIN / fingerprint / face, or your password) before starting the siren or changing settings; unlocks for 5 minutes. STOP never needs it.

### Install
- `HurricaneDashboard-Setup-*.exe`: installer. `HurricaneDashboard-Portable-*.exe`: runs without installing.
- First launch opens **Connections** pre-filled with the factory defaults (`hurricane.local` / `Siren123!` and `weather-watcher.local` / `Weather123!`). Nothing is saved or sent until you press **Save & connect**; change the passwords afterwards.
- Requires Windows 10/11 (64-bit) and the boards on the same network.
- The app is **not code-signed**, so Windows SmartScreen may warn about an unknown publisher ("More info", then "Run anyway"). `SHA256SUMS.txt` lists the checksums of the files.

### Safety
This app is not a safety device; keep your independent hardware E-stop. Start modes need a deliberate hold, MANUAL and component test run only while held (the board's own failsafe switches them off if the app loses contact), and STOP is sent immediately and never queued. Automated tests run against simulated boards, so **do a bench check on real hardware with the siren safely unpowered** before relying on it. See the [dashboard README](https://github.com/awwgeez-its-drew/hurricane-controls/blob/main/dashboard/README.md).
