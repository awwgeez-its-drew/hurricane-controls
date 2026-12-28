# Hurricane Controls

[![CI](https://github.com/awwgeez-its-drew/hurricane-controls/actions/workflows/ci.yml/badge.svg)](https://github.com/awwgeez-its-drew/hurricane-controls/actions/workflows/ci.yml)

ESP32 firmware + web interface for controlling a motor-driven mechanical siren
(chopper, blower, rotator) — WAIL, ATTACK, FAST WAIL, and MANUAL run modes, a
Component Test page for bench-testing relays independently (including a
Growl Test mode that cycles blower/rotator/chopper one at a time), and a
mobile-friendly web UI served directly from the device.

## ⚠️ Safety & Disclaimer

This firmware was written exclusively to control a specific mechanical siren
system equipped with an independent, "old-school" mechanical/analog emergency
stop that physically disconnects mains power from all components. **This is a
hard requirement, not a suggestion.**

Several safety-relevant behaviors in this firmware — including "TEST MODE,"
which intentionally disables the software STOP button while active — assume
this hardware failsafe exists on your installation. If your build does not
include an independent, physically-wired emergency stop capable of cutting
all mains power to the system, **do not use this firmware**, or at minimum do
not use TEST MODE, and audit every code path making the same assumption
before relying on it.

This is a hobbyist project, shared as-is for others building similar
mechanical siren controllers. It is not a certified life-safety or industrial
control product, and it has not been evaluated by an electrician, safety
engineer, or regulatory body. Building and operating a device that switches
mains-voltage electromechanical equipment carries real risk of injury, death,
fire, or property damage if wired or used incorrectly.

By using this code, you accept full responsibility for:
- Correct, code-compliant electrical wiring, performed or reviewed by a
  qualified person where required by local law,
- Providing your own independent hardware emergency stop / mains disconnect,
- Verifying this firmware's behavior matches your specific hardware before
  relying on it in any safety-relevant context,
- Any consequences of using, modifying, or distributing this code.

If you enable the optional [Weather Watcher](docs/weather-watcher.md)
auto-activation add-on: it is a **best-effort, supplementary** automation,
dependent on your home internet, WiFi, and the National Weather Service's
API all being available at the moment a warning is issued. It fails silently
(no activation) rather than falsely triggering when any of those is
unreachable — which also means no activation at all during an outage. It
does not replace other warning methods (Wireless Emergency Alerts, NOAA
Weather Radio, your local emergency management agency's outdoor sirens,
etc.) — treat it as an extra layer, never your only one.

This project is licensed under the MIT License (see [LICENSE](LICENSE)),
which includes a standard "AS IS, WITHOUT WARRANTY OF ANY KIND" disclaimer.
Nothing in this README limits or modifies that license.

## Desktop dashboard (Windows)

[`dashboard/`](dashboard/README.md) is a Windows app that controls the siren
controller **and** the Weather Watcher from one window: live status, run modes,
component test, logs, every setting, OTA updates. No firmware changes needed.
Download the installer or portable `.exe` from the [Releases page](https://github.com/awwgeez-its-drew/hurricane-controls/releases)
(tags named `dashboard-v*`).

## Android app

[`mobile/`](mobile/README.md) is the dashboard's phone twin (Android 13+): the same control of both boards,
fingerprint/screen-lock before anything that moves or changes, and the Weather Watcher's ntfy alerts as phone
notifications. No firmware changes needed. Install the APK from the
[Releases page](https://github.com/awwgeez-its-drew/hurricane-controls/releases) (tags `android-v*`).

## Hardware requirements

- ESP32 dev board
- An independent mechanical/analog E-Stop that cuts mains power to the
  entire system (see disclaimer above — required, not optional)
- Chopper relay, blower SSR, and rotator relay, wired to the GPIOs in
  `src/config.h`
- Optional physical WAIL/ATTACK/STOP buttons (also configurable in
  `src/config.h`)

### Reference hardware

This firmware was written for and tested on the [ESP-32S WiFi Development
Board (NodeMCU-32S)](https://a.co/d/0iIUNPpi) — an ESP32-WROOM-32-based
board with a 30-pin GPIO breakout and USB-C. Other ESP32 dev boards should
work too, but pin numbering and the USB-serial chip may differ.

This project was built specifically to control the [1/2 Scale ACA Hurricane
Mk II](https://www.printables.com/model/929876-12-scale-aca-hurricane-mkii/),
a 3D-printed scale replica of the ACA Hurricane Mk II mechanical siren.
It should be adaptable to other similar chopper/blower/rotator siren
builds, but GPIO wiring and timing defaults may need adjustment.

## GPIO pinout

All pin assignments live in `src/config.h` and can be changed there if your
wiring differs.

| GPIO | Function | Mode | Active level |
|------|----------|------|--------------|
| 25 | Chopper relay | Output | LOW (energizes on LOW) |
| 26 | Blower SSR | Output | HIGH (energizes on HIGH) |
| 27 | Rotator relay | Output | LOW (energizes on LOW) |
| 2 | Status LED | Output | HIGH = on; see behavior below |
| 32 | WAIL / MANUAL button | Input, pull-up | LOW (pressed) — short tap = Wail, hold = Manual |
| 33 | ATTACK / FAST WAIL button | Input, pull-up | LOW (pressed) — short tap = Attack, hold = Fast Wail |
| 4 | STOP button | Input, pull-up | LOW (pressed) |

Note the chopper and rotator relays are active-LOW while the blower SSR is
active-HIGH — this is a real hardware difference (relay vs. solid-state
switching), not a typo, so wire and test each independently before trusting
the polarity.

**If the controller brownouts/restarts when the rotator (or another
relay-switched AC motor) stops**: this is relay contact arcing from the
motor's inductive kickback, not a firmware issue — the brief arc as the
contacts open is a broadband noise burst that can brown out nearby logic.
Confirmed fix: an RC snubber wired in parallel across the relay's switched
contacts (same two terminals the motor's hot lead runs through — COM and
NO), or equivalently across the motor's own leads; either placement gives
the collapsing field somewhere to go instead of arcing across the gap. Keep
the leads short and land it right at the terminals. Don't use a flyback
diode here — that only works for DC loads; across an AC line it conducts on
one half-cycle and does nothing useful (and can fail) on the other. For a
motor that's switched often, an AC-rated solid-state relay (zero-cross
switching) removes the arcing at the source, same as the blower's SSR.

Holding **WAIL + ATTACK together** jogs the rotator motor directly — a
maintenance convenience for turning the horn to the most aerodynamic
position by hand, not a siren mode. The rotator runs only while both are
held and stops the instant either is released. Only available while the
siren is fully idle (and blocks any new activation — mesh, web, button, or
weather — for as long as it's held), so it never fights the state
machine's own control of the rotator relay during a run.

### Status LED behavior

The status LED (GPIO 2) gives an at-a-glance read of the state machine
without needing the web UI open:

| State | LED |
|-------|-----|
| Idle, all normal | One brief (150ms) flash every 30 seconds |
| Idle, fault: Weather Watcher failing to poll or gone quiet, or home Wi-Fi down | 2 fast flashes every 30 seconds |
| Idle, tornado or severe thunderstorm watch | 3 fast flashes every 30 seconds |
| Idle, warning that has not sounded the siren | 5 fast flashes every 30 seconds |
| Idle, warning still active after it sounded the siren | Continuous fast flashing |
| Starting up / running (any active mode) | Strobe: bursts of rapid flashes with a short gap |
| Stopping (shutdown sequence in progress) | Steady on |

When more than one idle row applies, the lowest one in the table shows.

## Network security note

This device serves plain HTTP (no TLS). That's a deliberate, accepted
tradeoff for a hobbyist IoT device on a local/trusted network — not a bug.
If you need transport encryption, you'll need to add it yourself; this
project doesn't include it.

Its fallback WiFi access point is WPA2-protected (default password below,
changeable from Settings → Wi-Fi). If the stored AP password is ever shorter
than 8 characters, the AP falls back to open rather than locking you out.

The web UI login has its own protections: a password-complexity requirement
and a rate limit (5 failed attempts triggers a 30-second lockout) on the
login endpoint, independent of your WiFi security. Everything except the
login page and the one-word status pill on it requires a login session —
including the live-status WebSocket.

## Default credentials

| | Default |
|---|---|
| WiFi AP SSID | `HurricaneControls` |
| WiFi AP password | `Siren123!` (WPA2) |
| Login password | `Siren123!` |

The device boots into AP mode with the SSID above — connect to it directly
to reach the web UI before it's joined any home network. **Change the
default login and AP passwords immediately** from the Settings page; see
Setup below.

If a saved home network can't be joined at boot (for example, the router is
still starting up after a power outage), the device keeps its AP up and
retries the home network every 60 seconds, so it rejoins on its own.

Once configured, the device can join your home WiFi network instead of
staying in AP mode (Settings → Wi-Fi). Note: the ESP32 only supports
**2.4 GHz** WiFi, not 5 GHz — if your router broadcasts separate 2.4 GHz and
5 GHz networks (or names, e.g. `MyNetwork` vs. `MyNetwork-5G`), make sure you
join the 2.4 GHz one.

See [`CHANGELOG.md`](CHANGELOG.md) for what's new in each release, and
[`docs/bench-test.md`](docs/bench-test.md) for the checklist to run on real
hardware before trusting a new one.

## Setup

1. Install [PlatformIO](https://platformio.org/).
2. Open this repo and build/flash the `esp32dev` environment:
   ```
   pio run -t upload
   ```
3. On first boot, connect to the `HurricaneControls` WiFi access point (see
   Default credentials above) and browse to `http://hurricane.local` (or
   whatever hostname you later set from Settings > Wi-Fi) or the device's AP
   IP.
4. Log in with the default password.
5. **Change the default password immediately** from the Settings page.
   Passwords must be at least 8 characters and include an uppercase letter,
   a lowercase letter, a number, and a special character.
6. From Settings, join the device to your home 2.4 GHz WiFi network instead
   of staying in AP mode.

### Firmware updates over WiFi

After the first USB flash, later updates can be installed from the browser:
build with `pio run`, then on **Settings → Firmware Update** upload
`.pio/build/esp32dev/firmware.bin`. The upload is refused while the siren is
running or TEST MODE is on, no run can start while it's in progress, and the
controller restarts into the new firmware when it finishes.

Version 1.9.0 changed the partition table to make room for this, so
**updating to 1.9.0 itself must be done over USB**. Saved settings and WiFi
credentials are kept.

### Active-warning banner

Above the health strip, a banner lists NWS alerts the Weather Watcher is
currently tracking for your point — sorted most-severe first, color-coded
to match its category, with an "ACTIVATED THIS SIREN" tag on whichever one
most recently triggered this siren. Polled every 5 seconds (alerts don't
change as often as relay state, so this is separate from the live
WebSocket feed). An entry greys out and shows "last heard Nm ago" if the
Weather Watcher link goes quiet for 3+ minutes, and drops out entirely
once NWS's own expiration time passes (only once this board's clock is
synced). Nothing is shown when there's nothing active — no false
"all clear" box to second-guess.

### Hold-to-confirm activation buttons

WAIL, ATTACK, FAST WAIL, and the STOP bar require a deliberate hold rather
than a single tap — a fill overlay shows progress as you hold, and the
command only fires once the bar is full (1 second to start the siren, 0.4
seconds to stop it — stopping stays fast and easy). Releasing early cancels
with no effect. This guards against an accidental tap setting off the
siren; MANUAL's existing press-and-hold behavior and the Component Test
page's buttons are unchanged.

### System health strip

A small colored-dot bar above the main status card gives an at-a-glance
read on Wi-Fi, the Weather Watcher link, free memory, and whether an OTA
update is in progress — green/yellow/red for "all normal" / "worth a
look" / "needs attention." Tap it to expand the detail. It rides the same
live status feed as the mode badge, so it updates instantly, no separate
polling.

### Usage log and diagnostics

**Settings → Usage** shows lifetime run count and motor hours (kept across
restarts) plus the last 20 runs, mode, what triggered it, how long it ran,
and how it ended (completed, stopped by whom, failsafe, or INTERRUPTED if
the board lost power mid-run). The full history — not just the last 20 — is
persisted to flash and survives a restart or OTA update; a login-gated
"Export full log (CSV)" link downloads all of it. Entries show real dates
and times when the controller knows the time — from NTP on your home
network, or from the Weather Watcher's clock if one is connected —
otherwise "x min ago".

The Settings footer shows the reason for the last restart (power-on,
brownout, watchdog, …). A brownout there usually points to a power-supply
dip when a relay or motor switches — see the rotator/RC snubber note under
GPIO pinout above if it correlates with a specific relay turning a motor
off. A hardware watchdog restarts the controller if the firmware ever stops
responding for 8 seconds; it always boots with every relay off.

### Web Manual safety cutoff

Holding **MANUAL** in the web UI keeps the siren running only while your
browser keeps checking in (every half second). If the phone loses WiFi,
locks its screen, or the tab closes mid-hold, the siren stops within about
2 seconds and the usage log records a failsafe stop. The Component Test
page's hold buttons work the same way. Manual from the physical button is
unaffected.

## Meshtastic remote control (optional)

The firmware can be wired to a [Meshtastic](https://meshtastic.org) node
(tested with a Heltec V3) to trigger and stop the siren over LoRa mesh, with
a confirmation sent back over the mesh so you can see it worked from
anywhere in range — no WiFi needed.

**How it works**: the Meshtastic node's Serial Module, set to **Text Message
mode**, bridges UART traffic to mesh text messages in both directions. Text
you send over UART gets broadcast on the mesh; mesh text messages arrive
back over the same UART, prefixed with the sender's short node ID (e.g.
`3a3c: SIREN PING`) — the firmware strips that prefix automatically. (Two
other modes, "Simple" and "Default", were tried during bring-up and
confirmed not to work for this — Text Message mode is the one to use. See
`docs/meshtastic-integration.md` for the full story, including a real
Heltec V3 pin gotcha worth reading before wiring up your own node.)

**Wiring**: cross-connect UART TX/RX between the two boards, plus a shared
ground — both are 3.3V-logic ESP32-family chips, so no level shifting is
needed.

| Hurricane Controls (GPIO, `src/config.h`) | Meshtastic node |
|---|---|
| `MESH_RX_PIN` (16) | node's serial TX |
| `MESH_TX_PIN` (17) | node's serial RX |
| GND | GND |

On the Meshtastic side, enable the Serial Module on your channel of choice,
set its mode to **Text Message**, and set its baud rate to match
`MESH_BAUD` (default 38400) in `src/config.h`. Double-check the `rxd`/`txd`
pins you assign are genuinely free on your board — on a Heltec V3, GPIO1 is
NOT free (it's tied to battery-voltage sensing); GPIO2/GPIO3 are confirmed
to work.

**Commands** are plain text lines, prefixed with `SIREN` (case-insensitive,
configurable via `MESH_COMMAND_PREFIX` in `src/config.h`) so multiple sirens
can share one channel without responding to each other's traffic, followed
by an optional password (see below): `SIREN <command> <password>`, e.g.
`SIREN WAIL PASS123`.

| Command | Effect | Reply |
|---|---|---|
| `SIREN WAIL` / `SIREN ATTACK` / `SIREN FASTWAIL` / `SIREN GROWL` | Starts that run mode (Growl Test runs blower, then rotator, then chopper, one at a time, for their configured durations — see Settings → Growl Test) | `<MODE> ACTIVATED (activation point: MESH)` (or `ERR: busy` if already running) |
| `SIREN STOP` | Stops the current run | `STOP ACTIVATED (activation point: MESH)`, then `<MODE> CYCLE COMPLETED - SIREN STOPPED` once shutdown completes |
| `SIREN LOCK` / `SIREN UNLOCK` | Locks/unlocks the physical buttons (same as the Main page's lock icon) | `LOCAL BUTTON LOCKOUT ACTIVE` / `INACTIVE` |
| `SIREN WEATHERON` / `SIREN WEATHEROFF` | Enables/disables automatic weather-triggered activation (same as the Settings page toggle) | `WEATHER TRIGGER ENABLED` / `DISABLED` |
| `SIREN REBOOT` | Restarts the device | `OK: rebooting` |
| `SIREN PING` | Connectivity check (no password needed) | `MODE: ... // LOCAL CONTROLS ... // UPTIME: ... // CPU TEMP: ... // WW: ...` |

### Outgoing mesh broadcasts

Beyond replying to commands, the controller also proactively broadcasts
over the mesh whenever something happens — regardless of whether it was
triggered by a mesh command, the web UI, or a physical button. None of
these start with `SIREN`, so they're never mistaken for a command by
another unit sharing the channel:

| Event | Message |
|---|---|
| Any run mode starts | `\x07<MODE> ACTIVATED (activation point: LOCAL/WEB/MESH/NWS ALERT)` |
| Stop is invoked (even if nothing was running) | `\x07STOP ACTIVATED (activation point: LOCAL/WEB/MESH/NWS ALERT)` |
| A run cycle finishes, for any reason | `<MODE> CYCLE COMPLETED - SIREN STOPPED` |
| Physical-button lockout changes | `LOCAL BUTTON LOCKOUT ACTIVE` / `INACTIVE` |
| A physical button is pressed while locked out | `\x07<BUTTON> PRESSED - LOCKED OUT` (`BUTTON` = `STOP`/`WAIL`/`ATTACK`) |
| Automatic weather-triggered activation toggled (mesh command or Settings page, either source) | `WEATHER TRIGGER ENABLED` / `DISABLED` |
| Boot, once the Weather Watcher has reported its first real result (or after 2 minutes) | `STARTUP COMPLETE`, followed immediately by one STATUS line |
| Every 12 hours | `STATUS: <STANDBY\|MODE> - LOCAL CONTROL <LOCKED\|UNLOCKED> // UPTIME: <Xd Xh Xm> // CPU TEMP: <NN>F // WW: <OFF\|N/A\|STARTING\|OK\|ERROR>` |

`WW` reflects the Weather Watcher sub-board's own self-reported health (see
`docs/weather-watcher.md`): `OFF` if the weather-trigger toggle itself is
off, `N/A` if it's on but nothing has ever been heard from that board (link
never wired, or it's unpowered), otherwise `OK`/`ERROR` from its own last
WiFi/NWS API status push.

The activation, stop, and locked-button-press broadcasts carry a leading
BEL character (`\x07`), which Meshtastic is understood to treat as an
alert-style message on compatible apps rather than a normal silent one —
reserved for those since they represent something happening right now,
unlike the routine `CYCLE COMPLETED`/`STATUS` lines. Not independently
verified against a live Meshtastic app; confirm the actual notification
behavior on your hardware/client. The locked-button-press alert exists to
flag that someone is physically at the unit trying to use disabled
controls — it fires once per press (re-arms on release), not continuously
while held.

The CPU temperature reading comes from the ESP32's own internal die
sensor (`temperatureRead()`) — it reflects chip temperature, not ambient
room temperature, and reads noticeably warmer than the room; no extra
hardware is used or needed.

A run cycle finishing on its own (e.g. an Attack/Fast Wail duration
expiring) still produces the `CYCLE COMPLETED` message, without a
preceding `STOP ACTIVATED` — that message only fires for an explicitly
invoked stop. Any incoming line without the `SIREN` prefix — another
siren's traffic, general mesh chat — is silently ignored. Mesh commands
are gated by the same rules as the web UI: they're rejected while the
siren isn't idle, and `WAIL`/`ATTACK`/`FASTWAIL`/`STOP` are blocked while
TEST MODE is active.

**Sender whitelist**: beyond the `SIREN` prefix, commands are only accepted
from sender node IDs listed in the **Settings page → Mesh Settings** card
(comma-separated, e.g. `3A3C, 1B93`). An empty whitelist blocks everything —
add your node's ID before expecting any commands to work. A sender not on
the list gets no reply at all, same as unaddressed traffic.

**Command password**: also on the Mesh Settings card, an optional plaintext
password required as the last word of every command except `SIREN PING`
(e.g. `SIREN WAIL PASS123`). Leave it blank if you don't want one — an empty
password means none is required. A missing or wrong password is treated
exactly like a non-whitelisted sender: no reply at all, not an error.

**Security note**: beyond the whitelist and optional password, this feature
has no authentication beyond your Meshtastic channel's own encryption.
Anyone able to transmit on that channel — and whose node ID you've
whitelisted, and who knows your command password if you set one — can
command the siren, the same tradeoff already accepted for this project's
open WiFi AP and plain-HTTP web UI (see Network security note above) — use
a dedicated private channel, not a public/default one. This is an
additional command source into the same state machine as the web UI and
physical buttons; it does not bypass the independent hardware E-Stop
required in the Safety & Disclaimer section above.

## Weather Watcher — automatic NWS alert activation (optional)

A second, separately-flashed ESP32 (`weather-watcher/` in this repo) can
poll National Weather Service alerts for your exact coordinates — using
real storm-based warning polygons, not whole-county alerts — and
automatically trigger the siren over a dedicated wired link when a
confirmed/PDS/Tornado Emergency Tornado Warning or a Considerable/
Destructive Severe Thunderstorm Warning covers your location.

This is entirely optional hardware, independent of everything else in this
project. See [`docs/weather-watcher.md`](docs/weather-watcher.md) for
wiring, setup, the exact alert-matching criteria and their limitations, and
how it interacts with TEST MODE and the physical lock icon.

## Credits

Created by awwgeez.its.drew · Coded by Claude
