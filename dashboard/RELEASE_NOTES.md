**Hurricane Controls Dashboard v1.1**, an update to the Windows desktop app that controls the siren controller **and** the Weather Watcher from one window. It uses the boards' existing web API, so **no firmware changes are needed**.

### What's new in 1.1
- **System notifications:** Windows notifications for siren started / stopped, new and ended NWS alerts (a catastrophic tornado warning shows as **Tornado Emergency**), a board going offline (after 3 failed checks in a row) and coming back, and problems (NWS data unavailable, siren panel locked, TEST MODE left on for 10 minutes). Choose which ones under **Connections & System > Notifications**.
- **Runs in the system tray:** closing the window keeps the app running so notifications keep arriving; right-click the tray icon to open, send a test, or quit. Optional **Start with Windows**.
- **Check for updates:** the app checks GitHub for a newer release at startup and from **Connections & System > Updates**, and opens the download page. It never installs anything by itself.
- The sidebar title is now **Hurricane Siren**, with a credits line under the version number.

**Upgrading from 1.0:** install this version over the old one (or run the portable file). Your saved connections are kept. 1.0 has no update check, so this one needs a manual install.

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
