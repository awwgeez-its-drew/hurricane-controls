# Weather Watcher — NWS Alert Auto-Activation

This document describes the optional **Weather Watcher** add-on: a second,
separately-flashed ESP32 (firmware in `weather-watcher/` in this repo) that
polls National Weather Service alerts for a specific point, shows a live
dashboard of what's currently in effect, and automatically triggers the
siren on the main Hurricane Controls board over a dedicated wired link when
a warning crosses a configured severity threshold.

This is **not required** for the main siren controller to function — it's an
entirely optional, independent piece of hardware you can add later.

## Why a second board, and why point-based alerts

[api.weather.gov](https://api.weather.gov) serves **storm-based warnings**
(Tornado Warning, Severe Thunderstorm Warning, and a handful of others) with
a real polygon geometry — the actual shape of the warned storm cell, not the
whole county. Querying `/alerts/active?point=<lat>,<lon>` matches against
that real polygon, so you only get triggered for alerts that genuinely cover
your exact coordinates, not every alert anywhere in your county.

Doing the WiFi/HTTPS/JSON polling directly on the main siren board was
considered and rejected: it would add real RAM/flash pressure to a board
that's otherwise fully self-contained, and would make the siren's own
reliability depend on internet/WiFi/the NWS API all being up. Instead, a
second ESP32 — cheap, and architecturally the same "optional UART-connected
helper board" pattern already used for the Meshtastic bridge — does all the
internet-facing work, and only ever sends a short, simple command over a
dedicated wire to the main board.

## Alert categories

Every active alert covering your point is classified into one of **7
trigger categories** (or none, if it doesn't qualify for any), used both for
the dashboard's color-coding and for deciding whether to trigger the siren.
Each category has its own independently configurable siren mode
(`OFF`/`WAIL`/`ATTACK`/`FASTWAIL`) on the Settings page — `OFF` means the
alert still shows on the dashboard for awareness but never triggers.

| Category | Color | Condition |
|---|---|---|
| Tornado Emergency | Purple | Tornado Warning with `tornadoDamageThreat` = `CATASTROPHIC` |
| Tornado Confirmed | Purple | Tornado Warning with `tornadoDetection` = `OBSERVED`, or any `tornadoDamageThreat` tag present |
| Tornado Unconfirmed | Red | Tornado Warning not meeting either of the above (unconfirmed/radar-indicated) |
| Severe T-storm Destructive | Red | Severe Thunderstorm Warning with `thunderstormDamageThreat` = `DESTRUCTIVE` |
| Severe T-storm Considerable | Red | Severe Thunderstorm Warning with `thunderstormDamageThreat` = `CONSIDERABLE` |
| Severe T-storm Base | Orange | Severe Thunderstorm Warning with no damage-threat tag |
| Other Extreme Emergency | Purple | Any other event type, but only if `severity`=`Extreme` **and** `urgency`=`Immediate` **and** `certainty`=`Observed`, **and** that specific event type has been explicitly opted in (see below) |

**Naming.** NWS issues a Tornado Emergency as a Tornado Warning carrying the
`CATASTROPHIC` damage tag, so the raw NWS event string is still `Tornado Warning`.
Wherever an alert is shown to a person, a Tornado Emergency is called a
**Tornado Emergency**: both boards' web dashboards, the active-alert banner,
the Recent Alerts log, ntfy pushes, and the main board's Meshtastic `ALERTS`
line. The classification itself still uses the raw NWS fields. The
`CATASTROPHIC` pill stays next to it.

**PDS ("Particularly Dangerous Situation") label.** There is no structured NWS
field for this wording, only free text in the alert body, e.g. a Tornado
Warning's "This is a PARTICULARLY DANGEROUS SITUATION. TAKE COVER NOW!" or a
Tornado Watch's "...THIS IS A PARTICULARLY DANGEROUS SITUATION...". The
Weather Watcher looks for that phrase (any capitalization) in the alert's
description, headline and NWS headline, for **watches and warnings alike**, and
shows a separate **PDS** pill in addition to any damage tag (a PDS Tornado
Warning typically carries `CONSIDERABLE`; a Tornado Emergency carries
`CATASTROPHIC`; the pill never replaces either). ntfy pushes and Meshtastic text
add it too (`TORNADO EMERGENCY - CATASTROPHIC (PDS)`, `PDS Tornado Watch`).
It is a **label only**: categories, siren modes and notification priorities
are unchanged. The description text is large (about 2.5 KB for a watch), so it
is only requested while the board has plenty of free memory; on a low-memory
poll an alert keeps the PDS label it had on the previous poll. (The tag
mapping above still uses the structured fields: "any damage-threat tag
present" is what makes a Tornado Warning "Tornado Confirmed".)

A Watch (Tornado Watch, Severe Thunderstorm Watch) never triggers the siren and
carries no damage tag, but can carry the PDS label.

### Other Extreme Emergency — per-type opt-in

Tornado and Severe Thunderstorm Warnings are the only NWS products with
dedicated structured damage/confirmation tags. Everything else that can
reach `severity=Extreme`/`urgency=Immediate`/`certainty=Observed` — Fire
Warning, Civil Emergency Message, Hazmat/Radiological/Nuclear warnings,
Flash Flood/Flood Warning, Tsunami Warning, and similar — shares one
category with one configured siren mode, **but none of them trigger by
default**. Each specific warning type must be individually checked on from
the Trigger Modes card's list before it can ever activate, even though it
technically meets the severity/urgency/certainty bar. This is deliberate:
an alert type that's irrelevant to your location (e.g. a Flood Warning,
if you're well above any flood plain) stays silent unless you explicitly
add it, rather than requiring you to find and disable it after the fact.
The full candidate list and the exact NWS event strings it matches live in
`weather-watcher/src/other_extreme_types.h`.

### Active-alerts-only safeguard

Regardless of category, an alert is skipped entirely unless NWS marks it
`status`=`Actual` and its `messageType` isn't `Cancel` or `Error` — a
defensive check against a stale, historical, or test record somehow being
returned. This is a status/messageType check only, **not** a full ISO 8601
`expires` timestamp comparison against the current time — a deliberate
simplification, since `status`/`messageType` already rule out the realistic
failure modes (a cancelled or test product) without needing clock-accurate
expiry math on an embedded device.

## Re-triggering on escalation

Each tracked warning is keyed by its **VTEC event identifier** (issuing
office + phenomena + significance + event-tracking-number, parsed from
`properties.parameters.VTEC`) — not by `properties.id`. This matters because
**NWS issues a brand-new `id` for every single update to an ongoing
warning** (a continuation, an upgrade, a cancellation — anything), even
though it's fundamentally the same warning event throughout its life. The
VTEC identifier is what actually stays stable across that whole lifecycle.

By default, a given warning event triggers the siren **once** — the first
time its category's configured mode isn't `OFF`. If the Settings page's **"Re-
trigger if an already-triggered alert escalates further"** toggle is on, a
warning that already triggered can trigger again later if it escalates to a
*higher* category than it had already acted on — e.g. a Tornado Warning that
triggered once when it was confirmed, then later gets upgraded to a Tornado
Emergency. It will not re-trigger for a re-issuance that doesn't represent a
real escalation (e.g. a routine continuation with unchanged tags), since the
category it's already acted on hasn't increased.

## Dashboard

The **public homepage** (`/`) — no login required, since it's read-only
status/awareness, not control. Polls `/status-data` once per second:

- **Header** — "Weather Watcher" links to this repo, matching the main
  board's attribution convention.
- **Status lights** — green/red dots for **Wi-Fi**, **NWS API**, and
  **Controller Link**. Tap any of them to expand a plain-English detail
  line: "Status OK" when healthy, or the specific problem otherwise (e.g.
  "Location not configured", an HTTP error code, "Wi-Fi not connected", a
  wiring-check message). NWS API is only green once the location is
  configured *and* the most recent poll succeeded. Controller Link reflects
  the dedicated UART wire to the main board — it's tested automatically
  once at startup, and **tapping it fires a fresh on-demand test** (unlike
  the other two lights, which just show their already-known status). It
  stays at its neutral default color until the first test resolves (up to
  ~3 seconds).
- **Clock** — current time in 24-hour `HH:MM:SS`, from NTP (see below), set
  in Roboto. Shows "Not synced" until the clock has successfully synced.
  Directly below it: the board's own CPU temperature (internal die sensor,
  same caveat as the main board's — reads warmer than ambient) and uptime.
- **Last polling attempt** — timestamp of the most recent poll, success or
  failure.
- **Current Alerts** — every alert in a visible category (see table above),
  sorted most-severe-first, color-coded, each linking (opens in a new tab)
  to its raw `api.weather.gov` record — NWS retired their human-readable
  per-alert webpage, so this is the closest thing to an official source
  link that still reliably resolves. An alert that has triggered the siren
  carries a **"SIREN ACTIVATED"** tag. The list is rebuilt from scratch
  every poll, so an alert that's no longer active simply disappears on the
  next cycle. When nothing's active, this card shows a green-outlined
  checkmark box instead of just quiet empty space.
- **Recent Alerts** — the last 20 trigger-queue outcomes (persisted across
  reboots in `/alertlog.jsonl` — see `weather-watcher/src/alertlog.h`),
  color-coded by disposition: green for a successful siren activation,
  yellow for `AUTO_OFF`/`BADCMD`, red for `NO_RESPONSE`/`GAVE_UP_*` (a real
  miss worth investigating), grey for `NOTIFY_ONLY`/`ALREADY_ACTIVE`. Most
  recent first, with a timestamp and the alert's VTEC id. A login-gated
  "Export full log (CSV)" link (`GET /alertlog.csv`) downloads the complete
  history, not just these 20.
- **Footer** — version number and attribution, both linking to this repo,
  matching the main board's Settings page.

## Settings

Everything that changes device state lives behind the password wall at
`/settings` (a Settings icon on the Dashboard links here; logging in from
`/login` lands here directly). All cards are collapsed by default (tap the
title to expand) — same pattern as the main Hurricane Controls board's
Settings page. The restart icon (confirm-then-restart, same flow as the main
board) lives in this page's navbar, not the public Dashboard's.

- **Wi-Fi** — a **Device Hostname** field (letters/digits/hyphens, default
  `weather-watcher`) that sets both the name your router shows for this
  device in its connected-devices list and its `http://<hostname>.local`
  mDNS address — previously only the `.local` address was configurable (as
  a compile-time constant), and nothing set the router-visible name at all.
  Saved independently of the SSID/password below, since changing it
  shouldn't require re-entering Wi-Fi credentials. Below that: join a
  network or fall back to AP-only mode.
- **Security** — change the login password (same complexity policy as the
  main board: 8+ characters, upper/lower/digit/special).
- **Alert Location** — latitude/longitude (not a zip/city), the User-Agent
  contact string, and polling: the normal interval, optional faster intervals
  while a watch or a warning is active (off by default; 30 s is the fastest
  allowed, and they never slow polling down), and how many failed polls in a
  row it takes to notify (1-20, default 3).
- **Trigger Modes** — an independent run mode (`OFF`/`WAIL`/`ATTACK`/
  `FASTWAIL`) for each of the 6 Tornado/Severe-T-storm categories, the
  re-trigger-on-escalation toggle, and the **Other Extreme Emergency**
  subsection: one shared siren mode plus a scrollable checklist of specific
  NWS warning types (Fire Warning, Civil Emergency Message, Hazmat,
  Flash Flood Warning, etc.) — only checked types can ever trigger, all
  unchecked by default (see "Other Extreme Emergency — per-type opt-in"
  above).
- **Time (NTP)** — NTP server (default `pool.ntp.org`), how often to
  re-sync (default every 12 hours), a **time zone dropdown** (Eastern/
  Central/Mountain/Arizona/Pacific/Alaska/Hawaii), and an **"Automatically
  adjust for Daylight Saving Time"** checkbox (ignored for Arizona/Hawaii,
  which never observe DST). The firmware maps this friendly selection to
  the matching POSIX TZ string internally (`weather-watcher/src/main.cpp`'s
  `posixTzFor()`) before handing it to `configTzTime()`, so the clock still
  adjusts for DST on its own twice a year with no string-editing required.
  Applied immediately on save, no reboot needed — though it only has
  anything to sync against while connected to WiFi with internet access.
- **Notifications (ntfy)** — push notifications via
  [ntfy](https://ntfy.sh) (self-hosted or ntfy.sh), off by default. Server
  URL, topic (a shared secret — use a long, random one, not something
  guessable), and a write-only bearer token (masked, never echoed back by
  `/settings-data`, never logged, saved through its own `POST /ntfy-token`
  endpoint — same pattern as the login password). "Verify server
  certificate" is on by default (an embedded ISRG Root X1 lets this board
  validate ntfy.sh and almost any self-hosted instance, since those are
  nearly always Let's Encrypt-issued, without needing internet access to a
  CA for the check itself); turning it off falls back to no verification,
  for anything else (e.g. a self-signed local instance). Seven toggles pick
  which alert categories notify (independent of whether that category's
  siren mode is OFF — "notify but don't trigger" and "trigger but don't
  notify" are both expressible), plus toggles for faults (NWS polling
  failing, once the set number of polls in a row have failed, then a single "polling
  restored" after the first success; and a siren that never confirmed a command), the three non-NWS activation
  sources (physical button/web UI/Meshtastic), the siren stopping/cycle
  completing, lockout/weather-trigger toggles + a locked button pressed,
  and the boot announcement + 12-hour status push — together mirroring
  everything `src/mesh.h` broadcasts over Meshtastic (see
  `docs/uart-protocol.md`'s `SX ...` events for exactly what maps to
  what), except the Weather Watcher's own health (`WEATHER WATCHER LOST`/
  `RECOVERED`/`ERROR`): `LOST` can't be mirrored over the very link
  that's gone quiet, and `ERROR`/`RECOVERED` would just repeat what this
  board already told the main board via `WX STATUS`, duplicating its own
  NWS-poll-failing/recovered pushes. Real activations and warnings (the
  siren actually running, or a real NWS warning crossing threshold even
  with that category's siren mode off) push at ntfy's top priority with
  a 🚨 tag, faults at high priority with a ⚠️ tag, and everything else
  (stops, toggles, status) at normal priority — so an urgent notification
  is visually distinct from routine chatter at a glance. A "Send Test
  Notification" button queues a one-off message so you can confirm the
  topic/token/cert setup works. These notifications are a **supplement**,
  never a replacement, for the siren and the Settings page itself — a dead
  phone battery, no Wi-Fi, or a crashed app can all silently stop them from
  arriving.

## Login

Same mechanism as the main Hurricane Controls board: a single password,
session cookie (`HttpOnly`, `SameSite=Strict`), and a lockout after 5 failed
attempts (30 seconds). Default password is `Weather123!` — **change it** from
the Security card before relying on this device, same as you would on the
main board. Logging in lands on `/settings`, since that's the only page the
password actually protects.

The fallback `WeatherWatcher` access point is WPA2-protected — default AP
password `Weather123!`, changeable from the Wi-Fi card. Like the main board,
it keeps retrying a saved home network every 60 seconds after falling back
to AP mode, so it rejoins on its own once the router is back.

Later firmware updates can be uploaded from **Settings → Firmware Update**
(`weather-watcher/.pio/build/esp32dev/firmware.bin`). Version 1.5.0 changed
the partition table to allow this, so updating to 1.5.0 itself must be done
over USB; saved settings are kept. The Settings footer shows the reason for
the last restart, and a 30-second hardware watchdog restarts the board if it
ever stops responding.

## Wiring

A dedicated, directly-wired UART link — not shared with the Meshtastic bridge
(which uses its own separate UART2 link; see `docs/meshtastic-integration.md`).
Both boards are 3.3V-logic ESP32s, so no level shifting is needed.

| Weather Watcher (`weather-watcher/src/config.h`) | Hurricane Controls (`src/config.h`) |
|---|---|
| `LINK_TX_PIN` (17) | `WEATHER_RX_PIN` (18) |
| `LINK_RX_PIN` (16) | `WEATHER_TX_PIN` (19) |
| GND | GND |

Baud rate must match on both sides: `LINK_BAUD` / `WEATHER_BAUD`, both
default to 38400.

## Wire protocol

**See [`docs/uart-protocol.md`](uart-protocol.md) for the full, current
protocol** (ACKs, the trigger retry queue, `WX ALERTS`, `SX` events,
`WX PING`/`OK: pong 2`) — the summary below covers only the original
trigger command, kept here for a quick read of the common case.

One command, sent by the Weather Watcher whenever a tracked warning first
crosses its activation threshold (or re-crosses it on escalation, if that
setting is on):

```
WX <MODE> <id> <descriptor>
```

`MODE` is one of `WAIL`, `ATTACK`, or `FASTWAIL` — configured independently
per alert category (Trigger Modes card). `MANUAL` and `GROWL` are
deliberately not reachable this way: `MANUAL` needs momentary-hold semantics
that don't fit an autonomous trigger, and `GROWL` is a diagnostic test mode,
not a warning tone. `id` is the alert's VTEC-derived tracking id (e.g.
`KOUN.TO.W.0023` — the same id already used for de-dup/escalation tracking
on this board), kept as NWS's own cross-referenceable identifier for the
specific warning. `descriptor` is a free-text "TYPE - THREAT LEVEL" string
(e.g. `TORNADO EMERGENCY - CATASTROPHIC`) derived from the alert's
classification. Both are carried through on the main board's own mesh
activation broadcast and its run log (see `docs/meshtastic-integration.md`)
— an older (pre-1.9.2 main / pre-1.5.1 Weather Watcher) pairing just won't
have them, since both ends need to agree on the 3-token format.

A second command, `WX PING`, is a pure link-health check — it never touches
the state machine and isn't gated by anything (not the auto-trigger toggle,
not TEST MODE). It's what powers the dashboard's **Controller Link** status
light: sent once automatically at Weather Watcher startup, and again
whenever that light is tapped.

A third message, `WX STATUS <OK|ERROR|PENDING> <detail>`, is unprompted and
fire-and-forget (no reply expected) — the Weather Watcher pushes its own
WiFi/NWS API health to the main board every 30 seconds (independent of the
NWS poll interval, so a WiFi drop shows up promptly even with a slow poll
cadence), once immediately at startup, and again right after every NWS poll.
`detail` mirrors the classification the dashboard's own status lights use:

| State | Sent as |
|---|---|
| Just booted, WiFi not up yet (first 2 minutes) | `PENDING Connecting to Wi-Fi` |
| WiFi down | `ERROR WiFi not connected` |
| WiFi up, no poll has reached the network yet | `PENDING Waiting for first poll` |
| Last N or more polls in a row failed (N = the failed-poll setting, default 3) | `ERROR <the poll error, truncated>` |
| Last poll failed, but fewer than N in a row | unchanged (`OK`, or `PENDING Waiting for first poll` if none has ever succeeded) |
| Otherwise | `OK All systems normal` |

A failed poll is reported as `ERROR` only once it is confirmed, i.e. after
**N consecutive failed attempts** (default 3, about 30 seconds with the normal retry
timing). The first successful poll clears it immediately. This is the same
threshold as the ntfy "NWS polling failing / restored" pushes (below), so the
main board's Meshtastic `WEATHER WATCHER ERROR` / `RECOVERED` messages and its
`WW:` health state don't flap on a one- or two-poll blip. The Weather Watcher's
own dashboard still shows every failed poll immediately.

`detail` is truncated to fit the main board's line buffer. The main board
surfaces this on its own Settings page (Weather Watcher card) and folds it
into its mesh `STATUS`/`PING` messages as `WW: OK`/`ERROR`/`STARTING` — see
`README.md` and `docs/meshtastic-integration.md`. The main board also holds
its mesh `STARTUP COMPLETE` announcement until it hears the first `OK` or
`ERROR` (up to 2 minutes). An older (pre-1.9.0) main board shows `PENDING`
as an error for those few seconds, which is harmless.

A fourth message, `WX TIME <epoch>`, follows each status push once the
Weather Watcher's own clock is NTP-synced. It's UTC seconds, fire-and-forget,
and the main board (1.9.0+) uses it to timestamp its run log only while it
has no NTP sync of its own (e.g. when it's in AP mode). An older main board
replies `ERR: unknown command`, which the Weather Watcher just logs.

The Weather Watcher polls once immediately at boot (and right after a late
WiFi join), rather than waiting a full poll interval first.

The main board replies on the same link:

| Reply | Meaning |
|---|---|
| `OK: triggered` | The mode started successfully |
| `OK: pong` | Reply to `WX PING` — the link is alive |
| `ERR: busy` | The siren was already running something |
| `ERR: disabled` | The Settings page "Automatic weather-triggered activation" toggle is off |
| `ERR: test mode active` | TEST MODE is active — see "Interaction with TEST MODE and lockout" below |
| `ERR: unknown command` | Malformed or unrecognized mode word |

One message flows the other direction, main board -> Weather Watcher — the
only command on this otherwise Weather-Watcher-initiated link: a bare
`REBOOT`, sent when the owner issues the mesh `SIREN WXREBOOT` command (see
`docs/meshtastic-integration.md`). It's unprompted and fire-and-forget, same
as everything else here — the Weather Watcher just restarts on receiving
it, with no reply (it has no mesh connectivity of its own to confirm back
through anyway).

There's no whitelist or password on this link, unlike the Meshtastic bridge
— the dedicated physical wire between the two boards is the trust boundary,
the same model used for the main board's own physical buttons.

## Interaction with TEST MODE and lockout

- **The plain lock icon (`buttons.locked`) does not block a weather
  trigger.** It never did for any remote source — it only ever restricts the
  physical button scan in `buttons.h`; the web UI and Meshtastic commands
  already bypass it too, and the weather link is consistent with that.
- **TEST MODE (`buttons.testModeActive`) does block it, hard.** TEST MODE's
  entire purpose is exclusive hardware access for the Test page's own
  component buttons during a bench test, and that must not be interrupted by
  an autonomous trigger — this is the one activation source every other path
  (web, mesh, weather) is equally blocked by.
- A dedicated Settings page toggle on the **main board**, **"Automatic
  weather-triggered activation"** (on by default), is a separate kill-switch
  independent of both of the above — turn it off any time you want the wire
  connected but inert.

## Setting up the Weather Watcher board

1. Flash `weather-watcher/` (its own PlatformIO project — `pio run -t
   upload` from inside that directory) onto a second ESP32.
2. Wire it to the main board per the table above.
3. On first boot it starts its own WiFi AP, `WeatherWatcher` (password
   `Weather123!`) — connect to it and browse to `http://weather-watcher.local` (or whatever hostname
   you later set, see below) or its AP IP.
4. Log in with the default password (`Weather123!`) and **change it
   immediately** from the Security card.
5. Join it to your home WiFi network (Wi-Fi card).
6. Set your **exact coordinates** (not your city/zip) in the Alert Location
   card. A latitude/longitude lookup from any map service works fine.
7. Set a **User-Agent contact** (your email, or a website) — required by the
   [NWS API's usage policy](https://www.weather.gov/documentation/services-web-api),
   which asks every client to identify itself.
8. Set your time zone and leave Auto DST on (and adjust NTP server/update
   frequency if you want something other than the defaults) in the Time
   card so the dashboard's clock and alert timestamps are correct.
9. Choose which run mode each alert category should trigger, whether
   escalation should re-trigger, and which specific Other Extreme
   Emergency warning types (if any) you want opted in (Trigger Modes
   card).
10. On the main Hurricane Controls board's Settings page, confirm "Automatic
    weather-triggered activation" is on (it's on by default).

## Known limitations

- **TLS certificate verification is disabled** (`WiFiClientSecure::
  setInsecure()`) for the HTTPS request to `api.weather.gov` — pinning
  NOAA's certificate chain on an ESP32 is possible but adds real
  maintenance burden (certs rotate) for a non-sensitive, read-only public
  API call. Traffic is still encrypted in transit; this only means the
  watcher doesn't verify it's talking to the genuine `api.weather.gov` and
  not a man-in-the-middle on your own network.
- **The polygon mini-map (Current Alerts → "Show map") depends on
  `api.weather.gov` allowing cross-origin browser fetches (CORS).** It's a
  public API clearly intended for this kind of client-side use, but this
  wasn't verified against a live connection while building it — this
  sandbox's network policy blocks reaching `api.weather.gov` directly. If
  "Show map" ever shows "Could not load the map (network or CORS error)"
  on real hardware, that's the thing to check first; the fallback would be
  proxying the request through the ESP32 instead of fetching it directly
  from the browser.
- **The clock depends on NTP/internet access.** In AP-only mode, or if your
  network has no internet route, the dashboard shows "Not synced" and alert
  timestamps fall back to "Unknown time"/an elapsed-seconds count instead of
  a wall-clock time.
- **This is a best-effort, supplementary automation, not a certified
  warning system.** It depends on your home internet, WiFi, and the NWS API
  all being available at the moment a warning is issued. If any of those is
  down, it fails silently (no activation) rather than falsely triggering —
  but that also means no activation at all during an outage. This does not
  replace other warning methods (Wireless Emergency Alerts, NOAA Weather
  Radio, outdoor warning sirens from your local emergency management
  agency, etc.) — treat it as an extra layer, not your only one.
- Not independently verified against a live, in-progress tornado/severe
  thunderstorm warning from this development environment (no internet
  access to `api.weather.gov` available while building this) — bench-test
  by temporarily pointing the watcher at coordinates with a real warning in
  progress somewhere, or by bench-testing the wiring/dispatch path with a
  deliberately mismatched location first to confirm nothing ever triggers
  when it shouldn't.
