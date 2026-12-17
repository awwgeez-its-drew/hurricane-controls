#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <time.h>
#include <cstring>
#include "config.h"
#include "sync.h"
#include "settings.h"
#include "other_extreme_types.h"
#include "poll_fault.h"
#include "poll_rate.h"
#include "pds.h"
#include "alertlog.h"
#include "ntfy.h"
#include <Preferences.h>

// Alert categories for display (Current Alerts card) and for deciding
// whether/when to trigger the main board. Numeric order matters: higher
// value = more severe, used both for sort order and for escalation
// comparisons (settingsMgr.s.repeatOnUpgrade re-triggers only on a move to a
// strictly higher category for the same tracked warning).
enum class AlertCategory : uint8_t {
    NONE = 0,
    THUNDERSTORM_BASE,
    OTHER_EXTREME,
    THUNDERSTORM_CONSIDERABLE,
    TORNADO_UNCONFIRMED,
    THUNDERSTORM_DESTRUCTIVE,
    TORNADO_CONFIRMED,
    TORNADO_EMERGENCY,
    // Appended, not inserted — these values are persisted (AlertLogEntry's
    // category byte, alertlog.h) and mirrored to the main board as a raw
    // number (src/weather_link.h's LinkedAlert::category), so inserting
    // earlier in this list would silently relabel every already-stored
    // entry and desync the main board's own hardcoded copy of this
    // mapping (src/webserver.h's alertCategoryColor()). Display-only —
    // see classify()/poll() — never map to a siren mode or enter the
    // trigger queue/AlertLog.
    TORNADO_WATCH,
    SEVERE_TSTORM_WATCH,
};

inline const char* categoryColor(AlertCategory c) {
    switch (c) {
    case AlertCategory::TORNADO_EMERGENCY:
    case AlertCategory::TORNADO_CONFIRMED:
    case AlertCategory::OTHER_EXTREME:        return "purple";
    case AlertCategory::TORNADO_UNCONFIRMED:
    case AlertCategory::THUNDERSTORM_DESTRUCTIVE:
    case AlertCategory::THUNDERSTORM_CONSIDERABLE: return "red";
    case AlertCategory::THUNDERSTORM_BASE:    return "orange";
    case AlertCategory::TORNADO_WATCH:        return "red";
    case AlertCategory::SEVERE_TSTORM_WATCH:  return "yellow";
    default:                                  return "";
    }
}

// Warnings (anything that can actually trigger the siren, plus Other
// Extreme) rank above Watches in the Current Alerts list — see where
// this sorts `fresh[]` in poll() and webserver.h's /alerts endpoint.
inline bool categoryIsWatch(AlertCategory c) {
    return c == AlertCategory::TORNADO_WATCH || c == AlertCategory::SEVERE_TSTORM_WATCH;
}

// "TYPE - THREAT LEVEL" string sent to the main board alongside a trigger,
// for its mesh activation broadcast (e.g. "TORNADO EMERGENCY - CATASTROPHIC").
// OTHER_EXTREME has no fixed type (it covers whichever NWS event types the
// owner opted into otherExtremeIncluded), so it uses the alert's own event
// name instead.
inline String categoryDescriptor(AlertCategory c, const char* event) {
    switch (c) {
    case AlertCategory::TORNADO_EMERGENCY:         return "TORNADO EMERGENCY - CATASTROPHIC";
    case AlertCategory::TORNADO_CONFIRMED:         return "TORNADO WARNING - CONFIRMED";
    case AlertCategory::TORNADO_UNCONFIRMED:       return "TORNADO WARNING - UNCONFIRMED";
    case AlertCategory::THUNDERSTORM_DESTRUCTIVE:  return "SEVERE THUNDERSTORM - DESTRUCTIVE";
    case AlertCategory::THUNDERSTORM_CONSIDERABLE: return "SEVERE THUNDERSTORM - CONSIDERABLE";
    case AlertCategory::THUNDERSTORM_BASE:         return "SEVERE THUNDERSTORM - BASE";
    case AlertCategory::OTHER_EXTREME: {
        String ev = event;
        ev.toUpperCase();
        return ev + " - EXTREME";
    }
    default: return "";
    }
}

// Human-facing alert name. NWS issues a "Tornado Emergency" as a Tornado
// Warning carrying the CATASTROPHIC damage tag, so the raw event string is
// still "Tornado Warning"; show the name people actually use. Everything that
// is shown to a person (dashboard, main board, log, push notifications) goes
// through this; classification keeps using the raw NWS event string.
inline String displayEvent(AlertCategory c, const char* event) {
    return c == AlertCategory::TORNADO_EMERGENCY ? String("Tornado Emergency") : String(event);
}

// PDS is shown in addition to the damage tag / threat level, never instead of it.
inline String withPds(const String& text, bool pdsFlag) { return pdsFlag ? text + " (PDS)" : text; }
inline String pdsPrefix(bool pdsFlag, const String& event) { return pdsFlag ? String("PDS ") + event : event; }

// One alert currently in the active feed that's severe enough to display.
// Rebuilt from scratch on every poll — an alert that's no longer in the
// NWS feed simply stops appearing here on the next cycle.
struct CurrentAlert {
    String id;            // full api.weather.gov URL — used as the "view on NWS" link
    String event;         // display name, e.g. "Tornado Warning", "Tornado Emergency", "Fire Warning" (see displayEvent())
    String headline;      // NWS-provided headline, falls back to event name
    String areaDesc;
    AlertCategory category = AlertCategory::NONE;
    bool   triggeredSiren = false;
    char   vtecKey[20] = ""; // same id used for dedupe/the trigger queue/the log
    uint32_t expEpoch  = 0;  // 0 if unparseable or this board's clock isn't synced
    bool   pds = false;      // NWS text says "PARTICULARLY DANGEROUS SITUATION" (label only; see pds.h)
};

struct RecentTrigger {
    String   event;
    String   mode;
    uint32_t epoch = 0;  // 0 = time wasn't synced yet when this fired
};

// Polls api.weather.gov for active alerts covering settingsMgr.s.latitude/
// longitude, classifies each into an AlertCategory, and sends a
// "WX <MODE> <descriptor>" command over the dedicated UART link to the
// Hurricane Controls main board the first time a tracked warning event
// crosses that category's configured mode (anything other than "OFF") —
// <descriptor> is a human-readable "TYPE - THREAT LEVEL" string (see
// categoryDescriptor() below), which the main board relays on its own
// mesh activation broadcast so a remote operator sees not just that a
// weather alert fired, but what kind and how severe.
//
//   - Tornado Warning: CATASTROPHIC damage tag -> TORNADO_EMERGENCY;
//     tornadoDetection "OBSERVED" or any damage tag at all -> TORNADO_CONFIRMED
//     (there's no separate structured "PDS" field, so "any damage-threat tag"
//     is the proxy); otherwise -> TORNADO_UNCONFIRMED.
//   - Severe Thunderstorm Warning: DESTRUCTIVE damage tag -> THUNDERSTORM_DESTRUCTIVE;
//     CONSIDERABLE -> THUNDERSTORM_CONSIDERABLE; otherwise -> THUNDERSTORM_BASE.
//   - Anything else: only classified as OTHER_EXTREME if severity=="Extreme" AND
//     urgency=="Immediate" AND certainty=="Observed" AND its event type has been
//     explicitly opted into settingsMgr.s.otherExtremeIncluded (see
//     other_extreme_types.h) — an unlisted or not-opted-in event type is never
//     classified at all, however severe, so e.g. a Flood Warning stays silent
//     for an owner who isn't in a flood-prone area unless they add it themselves.
//
// Each of the 7 non-NONE categories maps 1:1 to its own configurable mode
// field in Settings (OFF/WAIL/ATTACK/FASTWAIL) — a category only ever
// triggers if its mode isn't OFF.
//
// Active-alerts-only safeguard: an alert is skipped entirely unless
// properties.status=="Actual" and properties.messageType isn't "Cancel" or
// "Error" — a defensive check against a stale/historical/test record. This
// is a status/messageType check only, not a full ISO8601 `expires` timestamp
// comparison — a deliberate, documented simplification (see docs/weather-watcher.md).
//
// De-duplication/escalation tracking is keyed by the warning's stable VTEC
// event identifier (office + phenomena + significance + ETN, parsed from
// properties.parameters.VTEC), not by properties.id — NWS issues a brand
// new id for every single update to an ongoing warning (continuations,
// upgrades, cancellations), even though it's still fundamentally the same
// warning event. Tracking by VTEC key means: a warning only ever triggers
// once by default, and — if settingsMgr.s.repeatOnUpgrade is enabled — can
// trigger again later if it escalates to a strictly higher category (e.g. a
// confirmed Tornado Warning that's later upgraded to a Tornado Emergency).

// Poll failure backoff schedule: 15s, 15s, 30s, 60s, then the configured
// interval — never slower than the interval itself (see
// NwsClient::nextPollDelayMs()). File-scope rather than a class static
// member: a static constexpr *member* that's runtime-indexed needs a
// separate out-of-class definition to link before C++17, which this
// toolchain (C++11) doesn't provide automatically.
static constexpr uint32_t WX_BACKOFF_SCHEDULE_MS[4] = {15000, 15000, 30000, 60000};

class NwsClient {
public:
    void begin() {
        Serial1.begin(LINK_BAUD, SERIAL_8N1, LINK_RX_PIN, LINK_TX_PIN);
        pinMode(STATUS_LED, OUTPUT);
        loadTracked();
    }

    void update() {
        readReplies();
        checkLinkTestTimeout();
        updateTriggerQueue(millis());

        // Pushed to the main board independently of the NWS poll cadence
        // (which can be as slow as minutes) so a WiFi drop shows up there
        // reasonably quickly. The first push goes out on the very first
        // update() call.
        uint32_t now = millis();
        if (!statusPushedOnce_ || now - lastStatusPushTs_ >= STATUS_PUSH_INTERVAL_MS) {
            statusPushedOnce_ = true;
            lastStatusPushTs_ = now;
            sendStatusToController();
        }

        // First poll right away at boot (and right after a late Wi-Fi join —
        // see requestPollSoon()) rather than a full poll interval later.
        // nextPollDelayMs() implements the failure backoff (15/15/30/60s then
        // the configured interval) — it collapses to the plain interval once
        // polls are succeeding, so this looks the same as before in the
        // common case.
        if (!pollSoon_ && everPolled_ && now - lastPollTs_ < nextPollDelayMs()) return;
        pollSoon_   = false;
        lastPollTs_ = now;
        poll();

        // Report the fresh result to the main board immediately, so it hears
        // the first real OK/ERROR within seconds of the first poll (its boot
        // announcement waits for exactly that).
        lastStatusPushTs_ = millis();
        sendStatusToController();
    }

    // stale: the dashboard's Current Alerts list hasn't been refreshed by a
    // *successful* poll recently enough to trust — shown greyed-out with an
    // age indicator rather than silently going out of date. Deliberately not
    // the same thing as lastPollSuccess_, which only reflects the single
    // most recent attempt (a backoff retry due any second still counts as
    // "not stale yet" as long as a success landed reasonably recently).
    bool stale() const {
        if (!everPolled_) return false; // nothing to be stale about yet — poll() hasn't run
        uint32_t maxAgeMs = settingsMgr.s.pollIntervalSec * 2000UL;
        if (maxAgeMs < 90000) maxAgeMs = 90000;
        return millis() - lastSuccessMs_ >= maxAgeMs;
    }
    uint32_t dataAgeSec() const {
        return lastSuccessMs_ ? (millis() - lastSuccessMs_) / 1000 : 0;
    }

    // The polling interval in force now — faster while a watch or warning in
    // the last good poll is still unexpired. Also shown on the dashboards.
    PollChoice pollRate() const {
        CtrlLock lock;
        const Settings& s = settingsMgr.s;
        bool watch = false, warning = false;
        uint32_t t = nowEpoch();
        for (uint8_t i = 0; i < currentAlertCount_; i++) {
            const CurrentAlert& a = currentAlerts_[i];
            if (t && a.expEpoch && a.expEpoch <= t) continue;
            if (categoryIsWatch(a.category)) watch = true;
            else warning = true;
        }
        PollRates r = { s.pollIntervalSec, s.watchPollEnabled, s.watchPollSec,
                        s.warningPollEnabled, s.warningPollSec };
        return choosePollRate(r, watch, warning);
    }

    // Called from main.cpp when Wi-Fi (re)joins the home network.
    void requestPollSoon() { pollSoon_ = true; }

    // Sends "WX PING" over the dedicated UART link and waits (non-blocking,
    // checked in update()) for the main board's "OK: pong" reply. Called
    // once at startup and on-demand from the dashboard's Controller Link
    // status row. A request while one is already in flight is ignored
    // rather than queued — the in-flight one will resolve within
    // LINK_TEST_TIMEOUT_MS either way.
    void requestLinkTest() {
        CtrlLock lock;  // also called from the web server's task
        if (linkTestInProgress_) return;
        linkTestInProgress_ = true;
        linkTestSentMs_     = millis();
        Serial1.println("WX PING");
    }

    // ── Status accessors (for the dashboard's /status-data endpoint) ───────
    bool   everPolled()      const { return everPolled_; }
    bool   lastPollSuccess() const { return lastPollSuccess_; }
    String lastPollError()   const { return lastPollError_; }
    uint32_t lastPollEpoch() const { return lastPollEpoch_; }
    bool   locationConfigured() const { return settingsMgr.s.latitude != 0.0f || settingsMgr.s.longitude != 0.0f; }

    bool   everTestedLink()    const { return everTestedLink_; }
    bool   linkTestInProgress() const { return linkTestInProgress_; }
    bool   linkOk()            const { return linkOk_; }
    String linkDetail()        const { return linkDetail_; }
    // True once we've heard a bare "OK: pong" (pre-ACK-protocol siren
    // firmware) rather than "OK: pong 2" — lets the Settings UI warn that
    // the paired main board predates the trigger-ACK protocol.
    bool   sirenLegacyProtocol() const { return sirenLegacyProtocol_; }
    const char* lastSxEvent()    const { return lastSxEvent_; }
    uint32_t    lastSxEventMs()  const { return lastSxEventMs_; }

    uint8_t currentAlertCount() const { return currentAlertCount_; }
    const CurrentAlert& currentAlert(uint8_t i) const { return currentAlerts_[i]; }

    uint8_t recentTriggerCount() const { return recentCount_; }
    const RecentTrigger& recentTrigger(uint8_t i) const { return recent_[i]; }

private:
    uint32_t lastPollTs_ = 0;
    uint32_t lastSuccessMs_ = 0;  // millis() of the last successful poll — see stale()

    bool     pollSoon_         = false;
    bool     polledOnline_     = false;  // a poll has actually reached the network

    // ── Poll failure backoff: 15s, 15s, 30s, 60s, then the configured
    // interval — never slower than the interval itself. A Retry-After
    // header on a 429/503 overrides the schedule for that one wait (capped).
    // Any success resets back to the start of the schedule.
    uint8_t  consecutiveFailures_ = 0;
    uint32_t retryAfterMs_        = 0;  // 0 = none in effect

    // Notification/report debounce (poll_fault.h): counts EVERY failed attempt,
    // including ones waiting out a Retry-After, which consecutiveFailures_ skips.
    PollFaultTracker pollFault_;

    uint32_t nextPollDelayMs() const {
        uint32_t intervalMs = pollRate().sec * 1000UL;
        // A server-requested wait is capped by the *normal* interval, so an
        // accelerated rate never overrides a rate limit.
        uint32_t normalMs = settingsMgr.s.pollIntervalSec * 1000UL;
        if (retryAfterMs_) return retryAfterMs_ < normalMs ? retryAfterMs_ : normalMs;
        if (consecutiveFailures_ == 0) return intervalMs;
        uint32_t backoff = WX_BACKOFF_SCHEDULE_MS[
            consecutiveFailures_ - 1 < 4 ? consecutiveFailures_ - 1 : 3];
        return backoff < intervalMs ? backoff : intervalMs;
    }

    // ── Periodic "WX STATUS <OK|ERROR|PENDING> <detail>" push to the main board
    uint32_t lastStatusPushTs_ = 0;
    bool     statusPushedOnce_ = false;
    static constexpr uint32_t STATUS_PUSH_INTERVAL_MS = 30000; // 30s
    // While Wi-Fi hasn't come up yet after boot (e.g. router still booting
    // after a power cut), report PENDING rather than ERROR for this long.
    static constexpr uint32_t STARTUP_GRACE_MS = 120000;

    // ── Non-blocking line reader for main-board replies ─────────────────────
    char    rxLine_[220]; // SX STATUS can carry many key=value tokens at once (Status Broadcast)
    uint8_t rxLen_ = 0;

    bool     everPolled_       = false;
    bool     lastPollSuccess_  = false;
    String   lastPollError_;
    uint32_t lastPollEpoch_    = 0;

    // ── Controller link test (WX PING / OK: pong) ───────────────────────────
    bool     everTestedLink_    = false;
    bool     linkTestInProgress_ = false;
    uint32_t linkTestSentMs_    = 0;
    bool     linkOk_            = false;
    String   linkDetail_        = "Not tested yet";
    bool     sirenLegacyProtocol_ = false;
    char     lastSxEvent_[40]   = "";
    uint32_t lastSxEventMs_     = 0;
    static constexpr uint32_t LINK_TEST_TIMEOUT_MS = 3000;

    // ── Current Alerts (rebuilt every poll) ─────────────────────────────────
    static constexpr uint8_t MAX_CURRENT = 8;
    static constexpr unsigned MAX_TEXT_LEN = 160;   // headline/areaDesc cap per alert
    CurrentAlert currentAlerts_[MAX_CURRENT];
    uint8_t      currentAlertCount_ = 0;

    // ── Recent triggers (most-recent-first, fixed size 5) ───────────────────
    static constexpr uint8_t MAX_RECENT = 5;
    RecentTrigger recent_[MAX_RECENT];
    uint8_t       recentCount_ = 0;

    // ── Tracked warning events, keyed by VTEC office.phenomena.sig.etn ──────
    // Persisted to NVS (one blob, loadTracked()/saveTracked()) so a reboot
    // mid-warning can't re-trigger or re-notify for the same event — see
    // docs/uart-protocol.md WP1 item 4.
    struct TrackedEvent {
        char     vtecKey[20] = {0};
        uint8_t  lastActedCategory   = 0;  // AlertCategory::NONE — highest category a final disposition has been reached for
        uint8_t  lastNotifiedCategory = 0; // highest category an ntfy notification has gone out for (WP4)
        uint32_t lastSeenMs  = 0;   // RAM-only (millis() doesn't survive reboot) — used for LRU eviction pre-NTP-sync
        uint32_t firstSeenEpoch = 0; // 0 = unknown (clock wasn't synced when first seen) — used for the 48h prune
        bool     used    = false;
        bool     pending = false;  // a trigger for this event is currently queued/in flight — don't enqueue a second
        uint8_t  pendingCategory = 0;
    };
    static constexpr uint8_t MAX_TRACKED = 16;
    TrackedEvent tracked_[MAX_TRACKED];
    bool trackedDirty_ = false;  // set on any change; saveTracked() only writes NVS when true

    TrackedEvent* findOrCreateTracked(const char* key, uint32_t now) {
        TrackedEvent* oldest = nullptr;
        for (auto& e : tracked_) {
            if (e.used && !strcmp(e.vtecKey, key)) { e.lastSeenMs = now; return &e; }
            if (!oldest || e.lastSeenMs < oldest->lastSeenMs) oldest = &e;
        }
        for (auto& e : tracked_) {
            if (!e.used) {
                strlcpy(e.vtecKey, key, sizeof(e.vtecKey));
                e.used = true;
                e.lastActedCategory = 0;
                e.lastNotifiedCategory = 0;
                e.lastSeenMs = now;
                e.firstSeenEpoch = nowEpoch();
                e.pending = false;
                trackedDirty_ = true;
                return &e;
            }
        }
        // Table full (>16 concurrent tracked events for one point — should
        // never happen in practice) — evict the least-recently-seen entry.
        strlcpy(oldest->vtecKey, key, sizeof(oldest->vtecKey));
        oldest->lastActedCategory = 0;
        oldest->lastNotifiedCategory = 0;
        oldest->lastSeenMs = now;
        oldest->firstSeenEpoch = nowEpoch();
        oldest->pending = false;
        trackedDirty_ = true;
        return oldest;
    }

    TrackedEvent* findTracked(const char* key) {
        for (auto& e : tracked_) if (e.used && !strcmp(e.vtecKey, key)) return &e;
        return nullptr;
    }

    // Drops entries whose warning expired at least 48h ago, once the clock
    // is synced (can't tell age without it, so entries just sit until then —
    // matches today's effective behavior when the clock is never synced).
    // Called once per poll; cheap (16-entry scan, no I/O unless something
    // actually gets pruned).
    void pruneTracked() {
        uint32_t now = nowEpoch();
        if (!now) return;
        for (auto& e : tracked_) {
            if (e.used && !e.pending && e.firstSeenEpoch &&
                now - e.firstSeenEpoch > 48UL * 3600) {
                e.used = false;
                trackedDirty_ = true;
            }
        }
    }

    // One blob, "wxwatch"/"tracked" (separate key from Settings' own data in
    // the same namespace). ~28 bytes/entry x 16 = well under NVS's practical
    // per-entry limits. Written only when trackedDirty_ (on change), not
    // every poll.
    void loadTracked() {
        Preferences p;
        p.begin("wxwatch", true);
        size_t n = p.getBytesLength("tracked");
        if (n == sizeof(tracked_)) p.getBytes("tracked", tracked_, sizeof(tracked_));
        p.end();
        // lastSeenMs is a millis() timestamp from a previous boot — meaningless
        // now, and would otherwise make every loaded entry look ancient for
        // eviction purposes. Reset to "now" so a fresh boot doesn't instantly
        // start evicting everything it just loaded.
        for (auto& e : tracked_) if (e.used) e.lastSeenMs = millis();
    }

    void saveTrackedIfDirty() {
        if (!trackedDirty_) return;
        Preferences p;
        p.begin("wxwatch", false);
        p.putBytes("tracked", tracked_, sizeof(tracked_));
        p.end();
        trackedDirty_ = false;
    }

    // Extracts "office.phenomena.significance.etn" from a raw P-VTEC string
    // like "/O.NEW.KOUN.TO.W.0123.2601010000Z-2601010100Z/". This stays
    // constant across a warning's entire lifecycle (NEW/CON/EXT/UPG/CAN),
    // unlike properties.id which changes on every single update.
    // Proleptic Gregorian days-since-epoch, pure integer arithmetic — the
    // standard Howard Hinnant civil-calendar algorithm. Used instead of
    // timegm() below, which isn't declared by every ESP32 toolchain's
    // libc (a GNU extension, not guaranteed present).
    static int32_t daysFromCivil(int y, int m, int d) {
        y -= m <= 2;
        int era = (y >= 0 ? y : y - 399) / 400;
        unsigned yoe = (unsigned)(y - era * 400);
        unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
        unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        return era * 146097 + (int)doe - 719468;
    }

    // NWS's "expires" field is ISO8601 with an explicit numeric offset
    // (e.g. "2026-10-25T18:30:00-05:00"), occasionally "Z" for UTC. Returns
    // 0 on anything unparseable rather than guessing.
    static uint32_t parseIso8601(const char* s) {
        if (!s || strlen(s) < 19) return 0;
        int y, mo, d, h, mi, se;
        if (sscanf(s, "%d-%d-%dT%d:%d:%d", &y, &mo, &d, &h, &mi, &se) != 6) return 0;
        time_t utc = (time_t)daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60 + se;
        const char* off = s + 19;
        int offSec = 0;
        if (*off == '+' || *off == '-') {
            int oh = 0, om = 0;
            sscanf(off + 1, "%d:%d", &oh, &om);
            offSec = ((*off == '-') ? -1 : 1) * (oh * 3600 + om * 60);
        }
        return (uint32_t)(utc - offSec);
    }

    static bool parseVtecKey(const char* vtec, char* out, size_t outSize) {
        if (!vtec || !*vtec) return false;
        char buf[96];
        strlcpy(buf, vtec, sizeof(buf));
        size_t len = strlen(buf);
        if (len && buf[0] == '/') memmove(buf, buf + 1, len--);
        if (len && buf[len - 1] == '/') buf[len - 1] = '\0';

        const char* office = nullptr;
        const char* phen    = nullptr;
        const char* sig     = nullptr;
        const char* etn     = nullptr;
        int idx = 0;
        char* saveptr = nullptr;
        char* tok = strtok_r(buf, ".", &saveptr);
        while (tok) {
            if      (idx == 2) office = tok;
            else if (idx == 3) phen   = tok;
            else if (idx == 4) sig    = tok;
            else if (idx == 5) etn    = tok;
            idx++;
            tok = strtok_r(nullptr, ".", &saveptr);
        }
        if (!office || !phen || !sig || !etn) return false;
        snprintf(out, outSize, "%s.%s.%s.%s", office, phen, sig, etn);
        return true;
    }

    // 0 = don't notify for this category, 1-5 = the ntfy priority to use.
    static int8_t categoryNotifyPriority(AlertCategory c) {
        switch (c) {
        case AlertCategory::THUNDERSTORM_BASE:         return settingsMgr.s.ntfyPriThunderstormBase;
        case AlertCategory::OTHER_EXTREME:             return settingsMgr.s.ntfyPriOtherExtreme;
        case AlertCategory::THUNDERSTORM_CONSIDERABLE: return settingsMgr.s.ntfyPriThunderstormConsiderable;
        case AlertCategory::TORNADO_UNCONFIRMED:        return settingsMgr.s.ntfyPriTornadoUnconfirmed;
        case AlertCategory::THUNDERSTORM_DESTRUCTIVE:   return settingsMgr.s.ntfyPriThunderstormDestructive;
        case AlertCategory::TORNADO_CONFIRMED:           return settingsMgr.s.ntfyPriTornadoConfirmed;
        case AlertCategory::TORNADO_EMERGENCY:           return settingsMgr.s.ntfyPriTornadoEmergency;
        case AlertCategory::TORNADO_WATCH:               return settingsMgr.s.ntfyPriTornadoWatch;
        case AlertCategory::SEVERE_TSTORM_WATCH:         return settingsMgr.s.ntfyPriSevereTstormWatch;
        default:                                         return 0;
        }
    }

    static AlertCategory classify(const char* event, JsonObject params,
                                   const char* severity, const char* urgency, const char* certainty) {
        // Display-only — never trigger, never enter the trigger queue/
        // AlertLog (see poll()'s isWatchCategory() branch below). No
        // damage-threat parsing; a Watch carries neither parameter.
        if (!strcmp(event, "Tornado Watch"))             return AlertCategory::TORNADO_WATCH;
        if (!strcmp(event, "Severe Thunderstorm Watch"))  return AlertCategory::SEVERE_TSTORM_WATCH;
        if (!strcmp(event, "Tornado Warning")) {
            const char* detection = params["tornadoDetection"][0] | "";
            const char* damage    = params["tornadoDamageThreat"][0] | "";
            bool hasDamageTag = params["tornadoDamageThreat"][0].is<const char*>();
            if (!strcmp(damage, "CATASTROPHIC")) return AlertCategory::TORNADO_EMERGENCY;
            if (!strcmp(detection, "OBSERVED") || hasDamageTag) return AlertCategory::TORNADO_CONFIRMED;
            return AlertCategory::TORNADO_UNCONFIRMED;
        }
        if (!strcmp(event, "Severe Thunderstorm Warning")) {
            const char* damage = params["thunderstormDamageThreat"][0] | "";
            bool hasDamageTag = params["thunderstormDamageThreat"][0].is<const char*>();
            if (!strcmp(damage, "DESTRUCTIVE")) return AlertCategory::THUNDERSTORM_DESTRUCTIVE;
            if (hasDamageTag) return AlertCategory::THUNDERSTORM_CONSIDERABLE;
            return AlertCategory::THUNDERSTORM_BASE;
        }
        if (!strcmp(severity, "Extreme") && !strcmp(urgency, "Immediate") && !strcmp(certainty, "Observed")) {
            const char* code = otherExtremeCodeForEvent(event);
            if (code && otherExtremeCodeIncluded(settingsMgr.s.otherExtremeIncluded, code))
                return AlertCategory::OTHER_EXTREME;
        }
        return AlertCategory::NONE;
    }

    static const char* modeForCategory(AlertCategory c) {
        switch (c) {
        case AlertCategory::TORNADO_UNCONFIRMED:        return settingsMgr.s.tornadoUnconfirmedMode;
        case AlertCategory::TORNADO_CONFIRMED:          return settingsMgr.s.tornadoConfirmedMode;
        case AlertCategory::TORNADO_EMERGENCY:          return settingsMgr.s.tornadoEmergencyMode;
        case AlertCategory::THUNDERSTORM_BASE:          return settingsMgr.s.thunderstormBaseMode;
        case AlertCategory::THUNDERSTORM_CONSIDERABLE:  return settingsMgr.s.thunderstormConsiderableMode;
        case AlertCategory::THUNDERSTORM_DESTRUCTIVE:   return settingsMgr.s.thunderstormDestructiveMode;
        case AlertCategory::OTHER_EXTREME:              return settingsMgr.s.otherExtremeMode;
        default:                                        return "OFF";
        }
    }

    void setPollResult(bool ok, const String& err) {
        CtrlLock lock;
        lastPollEpoch_   = nowEpoch();
        everPolled_      = true;
        lastPollSuccess_ = ok;
        lastPollError_   = err;
        if (ok) {
            consecutiveFailures_ = 0;
            retryAfterMs_        = 0;
            lastSuccessMs_       = millis();
        } else if (!retryAfterMs_ && consecutiveFailures_ < 255) {
            consecutiveFailures_++;
        }
        // Notifications are debounced (poll_fault.h): "failing" only after
        // settings' pollFailNotifyAfter consecutive failed attempts, and a
        // single "restored" on the first success after that. A shorter blip
        // sends nothing. (The dashboard's own status still shows every failure
        // immediately; only notifications and the report to the main board wait.)
        PollFaultTracker::Notice n = pollFault_.onResult(ok, (uint8_t)settingsMgr.s.pollFailNotifyAfter);
        if (n == PollFaultTracker::Notice::FAILING) {
            int8_t pri = settingsMgr.s.ntfyPriFaults;
            if (pri > 0) {
                ntfy.notify(pri, "NWS polling failing",
                    String("Consecutive failed polls: ") + (unsigned)pollFault_.streak() + ". Last error: " + err, "warning");
            } else {
                pollFault_.failingNoticeNotSent();   // Faults is off: don't send a stray "restored" later
            }
        } else if (n == PollFaultTracker::Notice::RESTORED) {
            int8_t pri = settingsMgr.s.ntfyPriFaults;
            if (pri > 0) {
                ntfy.notify(pri, "NWS polling restored",
                    "Polling is working again after " + String(pollFault_.lastRecoveredAfter()) + " failed attempts.", "white_check_mark");
            }
        }
    }

    static String capped(const char* str) {
        String out(str);
        if (out.length() > MAX_TEXT_LEN) out = out.substring(0, MAX_TEXT_LEN - 3) + "...";
        return out;
    }

    void poll() {
        if (WiFi.status() != WL_CONNECTED) { setPollResult(false, "Wi-Fi not connected"); return; }

        // Snapshot what this poll needs — the web server can rewrite
        // settings from its own task at any moment.
        char url[128];
        String ua;
        bool located;
        {
            CtrlLock lock;
            located = locationConfigured();
            snprintf(url, sizeof(url), "https://api.weather.gov/alerts/active?point=%.4f,%.4f",
                     settingsMgr.s.latitude, settingsMgr.s.longitude);
            ua = String("(HurricaneControlsWeatherWatcher, ") + settingsMgr.s.userAgentContact + ")";
        }
        if (!located) {
            setPollResult(false, "Location not configured — set latitude/longitude in Alert Location");
            return;
        }
        polledOnline_ = true;

        WiFiClientSecure client;
        client.setInsecure(); // no cert pinning — see docs/weather-watcher.md
        HTTPClient http;
        if (!http.begin(client, url)) { setPollResult(false, "Could not start HTTPS request"); return; }
        http.useHTTP10(true);          // no chunked encoding — getStream() is then the raw JSON body
        http.setConnectTimeout(10000);
        http.setTimeout(10000);
        http.addHeader("User-Agent", ua);
        http.addHeader("Accept", "application/geo+json");

        int code = http.GET();
        if (code != 200) {
            // Honor a rate-limit Retry-After on 429/503 for exactly one wait
            // (capped at 300s) instead of the normal backoff schedule.
            if (code == 429 || code == 503) {
                String ra = http.header("Retry-After");
                long seconds = ra.length() ? ra.toInt() : 0;
                if (seconds > 0) retryAfterMs_ = (uint32_t)(min(seconds, 300L)) * 1000UL;
            }
            setPollResult(false, (code > 0)
                ? ("HTTP " + String(code) + " from api.weather.gov")
                : ("Connection failed (error " + String(code) + ") — check Wi-Fi/internet"));
            http.end();
            return;
        }

        // Keep only the fields classify()/the dashboard use. Each alert's
        // description/instruction text alone can run to kilobytes, and an
        // outbreak can list dozens of alerts — unfiltered, the document could
        // exhaust the heap on top of the ~40KB the TLS session already holds.
        JsonDocument filter;
        static const char* const PROPS[] = {"id", "event", "status", "messageType", "severity",
                                            "urgency", "certainty", "headline", "areaDesc", "expires"};
        static const char* const PARAMS[] = {"VTEC", "tornadoDetection", "tornadoDamageThreat",
                                             "thunderstormDamageThreat", "NWSheadline"};
        for (const char* k : PROPS)  filter["features"][0]["properties"][k] = true;
        // The "PARTICULARLY DANGEROUS SITUATION" wording lives in the alert text, which is
        // large (a watch is ~2.5 KB). Ask for it only while there is plenty of heap; otherwise
        // each alert keeps the PDS flag it had on the previous poll (see below).
        const bool haveDescription = pds::canAffordDescription(ESP.getFreeHeap());
        if (haveDescription) filter["features"][0]["properties"]["description"] = true;
        for (const char* k : PARAMS) filter["features"][0]["properties"]["parameters"][k] = true;

        JsonDocument doc;
        DeserializationError err = deserializeJson(doc, http.getStream(), DeserializationOption::Filter(filter));
        http.end();
        if (err) {
            setPollResult(false, String("Failed to parse response: ") + err.c_str());
            return;
        }

        // Everything below is quick (no network) — hold the lock so the
        // dashboard never reads the alert lists mid-rewrite.
        CtrlLock lock;
        setPollResult(true, ""); // also resets consecutiveFailures_/retryAfterMs_
                                 // and sets lastSuccessMs_ for stale()/dataAgeSec()

        uint32_t now = millis();
        CurrentAlert fresh[MAX_CURRENT];
        uint8_t freshCount = 0;

        JsonArray features = doc["features"].as<JsonArray>();
        for (JsonObject feature : features) {
            JsonObject props = feature["properties"];
            // Almost always already the full "https://api.weather.gov/
            // alerts/urn:oid:..." URL, but SPC-issued products (Tornado/
            // Severe Thunderstorm Watch — SPC, not the local forecast
            // office, issues these) have been observed coming back as just
            // the bare "urn:oid:..." identifier with no URL prefix. Without
            // this, the dashboard's "View on NWS" link and its polygon map
            // fetch both silently fail (an unprefixed href/fetch target is
            // treated as relative to this board's own address). Normalize
            // once here so every downstream use of `id` can assume a real URL.
            const char* rawId = props["id"] | "";
            char idBuf[160];
            if (*rawId && strncmp(rawId, "http", 4) != 0)
                snprintf(idBuf, sizeof(idBuf), "https://api.weather.gov/alerts/%s", rawId);
            else
                strlcpy(idBuf, rawId, sizeof(idBuf));
            const char* id = idBuf;
            const char* event  = props["event"]       | "";
            const char* status = props["status"]      | "";
            const char* msgType = props["messageType"] | "";
            if (!*id || !*event) continue;

            // Active-alerts-only safeguard: never act on a non-current record.
            if (strcmp(status, "Actual") != 0) continue;
            if (!strcmp(msgType, "Cancel") || !strcmp(msgType, "Error")) continue;

            const char* severity = props["severity"]  | "";
            const char* urgency  = props["urgency"]   | "";
            const char* certainty = props["certainty"] | "";

            JsonObject params = props["parameters"];
            AlertCategory category = classify(event, params, severity, urgency, certainty);
            if (category == AlertCategory::NONE) continue;

            // PDS label: from the NWS text when we fetched it; otherwise carry over what this
            // alert showed on the previous poll (so a low-heap poll never drops the label).
            bool isPds = pds::alertIsPds(haveDescription ? (const char*)(props["description"] | "") : nullptr,
                                         props["headline"] | "", params["NWSheadline"][0] | "");
            if (!isPds && !haveDescription) {
                for (uint8_t pi = 0; pi < currentAlertCount_; pi++)
                    if (currentAlerts_[pi].id == id) { isPds = currentAlerts_[pi].pds; break; }
            }

            char key[20];
            if (!parseVtecKey(params["VTEC"][0] | "", key, sizeof(key))) {
                // VTEC-less (SPC-issued Watches never carry one) — dedup
                // key from the alert's own identifier instead. Take the
                // TAIL, not the head: these all share a long common prefix
                // ("https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.")
                // so truncating from the front would collide between
                // unrelated alerts — the trailing hash is what's distinct.
                size_t rawLen = strlen(rawId);
                size_t keyCap = sizeof(key) - 1;
                const char* tail = rawLen > keyCap ? rawId + (rawLen - keyCap) : rawId;
                strlcpy(key, tail, sizeof(key));
            }

            TrackedEvent* te = findOrCreateTracked(key, now);

            const char* mode = modeForCategory(category);
            uint8_t categoryVal = (uint8_t)category;
            // "acted" (lastActedCategory set) only once a disposition is
            // final — see finalizeQueueHead()/the OFF-mode branch just below
            // — not at enqueue time, so a still-pending retry doesn't look
            // like "already handled" and get silently skipped. `pending`
            // covers the in-between window so the same crossing can't be
            // queued twice while its first attempt is still resolving.
            bool firstTime = te->lastActedCategory == 0;
            bool escalated = settingsMgr.s.repeatOnUpgrade &&
                              te->lastActedCategory > 0 &&
                              categoryVal > te->lastActedCategory;
            if ((firstTime || escalated) && !te->pending) {
                if (categoryIsWatch(category)) {
                    // Display-only (see classify()) — dedup via the same
                    // TrackedEvent mechanism so a still-active Watch doesn't
                    // re-notify every poll, but deliberately no AlertLog
                    // entry: the Recent Alerts list is trigger-queue
                    // outcomes, and a Watch never attempts one.
                    te->lastActedCategory = categoryVal;
                    trackedDirty_ = true;
                    int8_t pri = categoryNotifyPriority(category);
                    if (pri > 0) {
                        ntfy.notify(pri, "Weather alert (watch)",
                            pdsPrefix(isPds, String(event)) + " — awareness only, never triggers the siren", "eye");
                    }
                } else if (!strcmp(mode, "OFF")) {
                    // Awareness-only crossing: no siren command, but still a
                    // real disposition (NOTIFY_ONLY) for the log/ntfy (WP3/
                    // WP4) to pick up, and still marks this category acted
                    // so it isn't re-evaluated every poll.
                    te->lastActedCategory = categoryVal;
                    trackedDirty_ = true;
                    Serial.printf("%s: category crossed with siren mode OFF -> NOTIFY_ONLY\n", key);
                    AlertLogEntry le;
                    le.epoch = nowEpoch();
                    strlcpy(le.vtecKey, key, sizeof(le.vtecKey));
                    strlcpy(le.event, displayEvent(category, event).c_str(), sizeof(le.event));
                    le.category = categoryVal;
                    strlcpy(le.sirenMode, "OFF", sizeof(le.sirenMode));
                    strlcpy(le.disposition, "NOTIFY_ONLY", sizeof(le.disposition));
                    le.escalation = escalated;
                    alertLog.record(le);
                    int8_t pri = categoryNotifyPriority(category);
                    if (pri > 0) {
                        // Still a real NWS warning crossing threshold, just
                        // without an activation — same per-category priority
                        // as an actual activation would use (see docs/uart-protocol.md).
                        ntfy.notify(pri, "Weather alert (auto-trigger off)",
                            displayEvent(category, event) + " — " + withPds(categoryDescriptor(category, event), isPds) +
                            " (siren mode OFF, awareness only)", "rotating_light");
                    }
                } else {
                    te->pending         = true;
                    te->pendingCategory = categoryVal;
                    enqueueTrigger(mode, key, withPds(categoryDescriptor(category, event), isPds), displayEvent(category, event).c_str(), categoryVal, escalated);
                }
            }

            if (freshCount < MAX_CURRENT) {
                CurrentAlert& ca = fresh[freshCount++];
                ca.id       = id;
                ca.event    = displayEvent(category, event);   // e.g. "Tornado Emergency"
                ca.headline = capped(props["headline"].is<const char*>() ? (const char*)props["headline"] : event);
                ca.areaDesc = capped(props["areaDesc"].is<const char*>() ? (const char*)props["areaDesc"] : "");
                ca.category = category;
                ca.pds      = isPds;
                // A Watch's lastActedCategory only ever means "already
                // notified" (see above) — never a real trigger.
                ca.triggeredSiren = !categoryIsWatch(category) && (te->lastActedCategory > 0);
                strlcpy(ca.vtecKey, key, sizeof(ca.vtecKey));
                ca.expEpoch = parseIso8601(props["expires"] | "");
            }
        }
        // Sort by severity, highest first: warnings (and Other Extreme)
        // always rank above Watches (display-only, never trigger —
        // categoryIsWatch()) regardless of their raw category number, then
        // by category value within each group (simple insertion sort — at
        // most MAX_CURRENT=8 entries, no need for anything fancier). Sorted
        // before the main board mirror below, so both boards' Current
        // Alerts lists come out in the same order.
        auto warnRank = [](AlertCategory c) { return categoryIsWatch(c) ? 0 : 1; };
        for (uint8_t i = 1; i < freshCount; i++) {
            CurrentAlert key = fresh[i];
            int j = i - 1;
            while (j >= 0 && (
                warnRank(fresh[j].category) < warnRank(key.category) ||
                (warnRank(fresh[j].category) == warnRank(key.category) &&
                 (uint8_t)fresh[j].category < (uint8_t)key.category))) {
                fresh[j + 1] = fresh[j];
                j--;
            }
            fresh[j + 1] = key;
        }

        sendAlertsSnapshot(fresh, freshCount);
        pruneTracked();
        saveTrackedIfDirty();
        for (uint8_t i = 0; i < freshCount; i++) currentAlerts_[i] = fresh[i];
        currentAlertCount_ = freshCount;
    }

    void recordRecentTrigger(const char* event, const char* mode) {
        for (int i = MAX_RECENT - 1; i > 0; i--) recent_[i] = recent_[i - 1];
        recent_[0].event = event;
        recent_[0].mode  = mode;
        recent_[0].epoch = nowEpoch();
        if (recentCount_ < MAX_RECENT) recentCount_++;
    }

    // ── Trigger retry queue (docs/uart-protocol.md WP1 item 2) ──────────────
    // vtecKey doubles as the alert's cross-referenceable unique ID sent to
    // the main board (no spaces, already NWS's own identifier). Only
    // queue_[0] is ever "in flight" — a strict FIFO, shifted down on
    // completion; MAX_QUEUED=8 is generous for how many distinct warnings
    // could plausibly be mid-retry at once for a single point.
    struct QueuedTrigger {
        bool     active      = false;
        char     vtecKey[20] = "";
        char     mode[10]    = "";
        String   descriptor;
        String   event;
        uint32_t firstSentMs = 0;
        uint32_t lastSentMs  = 0;
        uint8_t  sendCount   = 0;
        char     blockCode[12] = ""; // last retryable ACK code ("" = still awaiting any first ACK)
        uint8_t  category    = 0;
        bool     escalation  = false;
    };
    static constexpr uint8_t MAX_QUEUED = 8;
    QueuedTrigger queue_[MAX_QUEUED];

    void enqueueTrigger(const char* mode, const char* vtecKey, const String& descriptor, const char* event,
                         uint8_t category, bool escalation) {
        // A higher-category escalation for an already-queued event replaces
        // rather than duplicates — restart its attempt counter too, since
        // this is effectively a fresh trigger attempt.
        for (auto& q : queue_) {
            if (q.active && !strcmp(q.vtecKey, vtecKey)) {
                strlcpy(q.mode, mode, sizeof(q.mode));
                q.descriptor  = descriptor;
                q.event       = event;
                q.sendCount   = 0;
                q.blockCode[0] = '\0';
                q.category    = category;
                q.escalation  = escalation;
                return;
            }
        }
        for (auto& q : queue_) {
            if (!q.active) {
                q.active = true;
                strlcpy(q.vtecKey, vtecKey, sizeof(q.vtecKey));
                strlcpy(q.mode, mode, sizeof(q.mode));
                q.descriptor  = descriptor;
                q.event       = event;
                q.sendCount   = 0;
                q.blockCode[0] = '\0';
                q.category    = category;
                q.escalation  = escalation;
                return;
            }
        }
        Serial.printf("Trigger queue full (%u) — dropping %s %s\n", MAX_QUEUED, vtecKey, mode);
    }

    void transmitQueued(QueuedTrigger& q, uint32_t now) {
        Serial.printf("Trigger queue: sending WX %s %s %s (attempt %u)\n",
            q.mode, q.vtecKey, q.descriptor.c_str(), q.sendCount + 1);
        digitalWrite(STATUS_LED, HIGH);
        Serial1.print("WX ");
        Serial1.print(q.mode);
        Serial1.print(' ');
        Serial1.print(q.vtecKey);
        Serial1.print(' ');
        Serial1.println(q.descriptor);
        if (q.sendCount == 0) q.firstSentMs = now;
        q.lastSentMs = now;
        q.sendCount++;
    }

    void updateTriggerQueue(uint32_t now) {
        if (!queue_[0].active) return;
        QueuedTrigger& q = queue_[0];
        if (q.sendCount == 0) { transmitQueued(q, now); return; }
        if (q.blockCode[0]) {
            // A retryable block (STOPPING/JOG/OTA/TESTMODE) was ACKed —
            // keep retrying every 3s for up to 30s total from the first send.
            if (now - q.firstSentMs >= 30000) {
                char disp[24];
                snprintf(disp, sizeof(disp), "GAVE_UP_%s", q.blockCode);
                finalizeQueueHead(disp);
                return;
            }
            if (now - q.lastSentMs >= 3000) transmitQueued(q, now);
            return;
        }
        // No ACK at all yet for the most recent send — resend up to 3 times
        // (4 sends total) at 3s intervals, then give up.
        if (now - q.lastSentMs >= 3000) {
            if (q.sendCount >= 4) { finalizeQueueHead("NO_RESPONSE"); return; }
            transmitQueued(q, now);
        }
    }

    // "ACK <vtecKey> <CODE> [detail]" — only ever matched against the
    // current queue head, since that's the only trigger ever in flight.
    void handleAck(char* line) {
        char* p = line + 3; // skip "ACK"
        while (*p == ' ') p++;
        char* vtec = p;
        p = strchr(p, ' ');
        if (!p) return;
        *p = '\0'; p++;
        while (*p == ' ') p++;
        char* code = p;
        p = strchr(p, ' ');
        if (p) { *p = '\0'; p++; while (*p == ' ') p++; }

        if (!queue_[0].active || strcmp(queue_[0].vtecKey, vtec) != 0) return;
        QueuedTrigger& q = queue_[0];
        if      (!strcmp(code, "TRIGGERED")) finalizeQueueHead(q.sendCount > 1 ? "RETRIED_TRIGGERED" : "TRIGGERED");
        else if (!strcmp(code, "ACTIVE"))    finalizeQueueHead("ALREADY_ACTIVE");
        else if (!strcmp(code, "DISABLED"))  finalizeQueueHead("AUTO_OFF");
        else if (!strcmp(code, "BADCMD"))    finalizeQueueHead("BADCMD");
        else if (!strcmp(code, "STOPPING") || !strcmp(code, "JOG") ||
                 !strcmp(code, "OTA") || !strcmp(code, "TESTMODE")) {
            strlcpy(q.blockCode, code, sizeof(q.blockCode));
        }
    }

    void finalizeQueueHead(const char* disposition) {
        QueuedTrigger& q = queue_[0];
        Serial.printf("Trigger queue: %s %s -> %s\n", q.vtecKey, q.mode, disposition);
        if (!strcmp(disposition, "TRIGGERED") || !strcmp(disposition, "RETRIED_TRIGGERED"))
            recordRecentTrigger(q.event.c_str(), q.mode);
        TrackedEvent* te = findTracked(q.vtecKey);
        if (te) {
            te->pending       = false;
            te->lastActedCategory = te->pendingCategory;
            trackedDirty_ = true;
        }
        AlertLogEntry le;
        le.epoch = nowEpoch();
        strlcpy(le.vtecKey, q.vtecKey, sizeof(le.vtecKey));
        strlcpy(le.event, q.event.c_str(), sizeof(le.event));
        le.category = q.category;
        strlcpy(le.sirenMode, q.mode, sizeof(le.sirenMode));
        strlcpy(le.disposition, disposition, sizeof(le.disposition));
        le.attempts   = q.sendCount;
        le.escalation = q.escalation;
        alertLog.record(le);

        bool isFailure = !strcmp(disposition, "NO_RESPONSE") || !strncmp(disposition, "GAVE_UP_", 8);
        if (isFailure && settingsMgr.s.ntfyPriFaults > 0) {
            // Always the max priority whenever Faults is enabled at all —
            // a non-responding siren is more urgent than an NWS API hiccup
            // (see settings.h's ntfyPriFaults comment).
            ntfy.notify(5, "Siren did not respond",
                String(q.event.c_str()) + " — " + q.mode + " command " + disposition +
                " (" + q.sendCount + " attempt" + (q.sendCount == 1 ? "" : "s") + ")", "rotating_light");
        } else if (!strcmp(disposition, "TRIGGERED") || !strcmp(disposition, "RETRIED_TRIGGERED")) {
            int8_t pri = categoryNotifyPriority((AlertCategory)q.category);
            if (pri > 0) {
                ntfy.notify(pri, String(q.mode) + " activated",
                    String(q.event.c_str()) + " — " + q.descriptor, "rotating_light");
            }
        }

        for (uint8_t i = 1; i < MAX_QUEUED; i++) queue_[i - 1] = queue_[i];
        queue_[MAX_QUEUED - 1] = QueuedTrigger{};
    }

    // Unprompted, fire-and-forget push of this board's own WiFi/NWS API
    // health, so the main board's Settings page can show something more
    // useful than just "the link is alive" — mirrors the exact classification
    // already used for the dashboard's own status lights (see buildStatusJson()
    // in webserver.h), condensed into one line. Truncated well under the main
    // board's line buffer, since wifiDetail/lastPollError_ can run long.
    //
    // PENDING ("still starting up, nothing to report yet") is sent until a
    // poll has actually reached the network — the main board holds its
    // mesh boot announcement until it hears a real OK/ERROR (or gives up
    // after 2 minutes). An older main board just shows PENDING as an error
    // for those few seconds.
    //
    // Also pushes this board's NTP-synced clock as "WX TIME <epoch>", which
    // the main board uses for its run log when it has no NTP of its own.
    // Pushes the current alert list to the main board (docs/uart-protocol.md
    // section 2.1: "WX ALERTS <n>" / "WX ALERT ..." / "WX ALERTS END"),
    // feeding its active-warning banner (WP7). Called once per *successful*
    // poll, even when the list is empty or unchanged — re-sending an empty
    // list clears a stale banner, and the main board's own received-at
    // timestamp (weather_link.h's alertsReceivedMs()) only advances on an
    // actual send, which is what it uses to grey out/expire the banner if
    // this link stalls while a poll failure keeps happening instead.
    void sendAlertsSnapshot(const CurrentAlert* list, uint8_t count) {
        Serial1.print("WX ALERTS ");
        Serial1.println(count);
        for (uint8_t i = 0; i < count; i++) {
            const CurrentAlert& a = list[i];
            Serial1.print("WX ALERT ");
            Serial1.print(a.vtecKey[0] ? a.vtecKey : "-");
            Serial1.print(' ');
            Serial1.print((unsigned)a.category);
            Serial1.print(' ');
            Serial1.print(a.expEpoch);
            Serial1.print(' ');
            Serial1.print(a.pds ? "F1 " : "F0 ");      // flags token (bit0 = PDS), see docs/uart-protocol.md
            Serial1.println(a.event);
        }
        Serial1.println("WX ALERTS END");
    }

    void sendStatusToController() {
        bool wifiOk = WiFi.status() == WL_CONNECTED;
        const char* state;
        String detail;
        if (!wifiOk && !polledOnline_ && millis() < STARTUP_GRACE_MS) { state = "PENDING"; detail = "Connecting to Wi-Fi"; }
        else if (!wifiOk)            { state = "ERROR";   detail = "WiFi not connected"; }
        else if (!polledOnline_)     { state = "PENDING"; detail = "Waiting for first poll"; }
        // A failed poll is reported as ERROR only once it's confirmed (the
        // Settings threshold, poll_fault.h), so the main board's Meshtastic "WEATHER WATCHER
        // ERROR / RECOVERED" messages follow the same rule as the ntfy pushes.
        else if (!lastPollSuccess_ && pollFault_.confirmedBad()) { state = "ERROR"; detail = lastPollError_; }
        else if (!lastPollSuccess_ && lastSuccessMs_ == 0)        { state = "PENDING"; detail = "Waiting for first poll"; }
        else if (stale())            { state = "ERROR";   detail = "NWS data stale (" + String(dataAgeSec() / 60) + " min old)"; }
        else                         { state = "OK";      detail = "All systems normal"; }
        if (detail.length() > 48) detail = detail.substring(0, 48);
        Serial1.print("WX STATUS ");
        Serial1.print(state);
        Serial1.print(' ');
        Serial1.println(detail);

        uint32_t t = nowEpoch();
        if (t) {
            Serial1.print("WX TIME ");
            Serial1.println(t);
        }
    }

    // Non-blocking: readStringUntil() would stall the loop for up to a
    // second whenever a partial line was sitting in the buffer.
    void readReplies() {
        while (Serial1.available()) {
            char c = Serial1.read();
            if (c == '\n' || c == '\r') {
                if (rxLen_ > 0) {
                    rxLine_[rxLen_] = '\0';
                    rxLen_ = 0;
                    handleReply(rxLine_);
                }
            } else if (rxLen_ < sizeof(rxLine_) - 1) {
                rxLine_[rxLen_++] = c;
            }
        }
    }

    // Dispatches one "SX ..." unsolicited event from the main board
    // (weather_link.h's sendStatusEvents(), docs/uart-protocol.md section
    // 2.3) — mirrors src/mesh.h's own Meshtastic broadcasts onto ntfy,
    // except the Weather Watcher's own health (WEATHER WATCHER LOST/
    // RECOVERED/ERROR), which mesh.h never forwards here in the first
    // place — see weather_link.h's sendStatusEvents() comment for why.
    // body is "line + 3" from handleReply(), i.e. everything after "SX ".
    void handleSxEvent(char* body) {
        {
            CtrlLock lock;
            strlcpy(lastSxEvent_, body, sizeof(lastSxEvent_));
            lastSxEventMs_ = millis();
        }
        char rest[220];
        strlcpy(rest, body, sizeof(rest));
        char* tok = strtok(rest, " ");
        if (!tok) return;

        if (!strcmp(tok, "ACTIVATED")) {
            // One shared category for all three non-NWS activation sources
            // — the message itself names the activation point. An
            // NWS-triggered activation is never reported this way (see
            // sourceWord() in weather_link.h), so there's no
            // double-notification with finalizeQueueHead()'s own TRIGGERED
            // push below.
            char* modeW = strtok(nullptr, " ");
            char* srcW  = strtok(nullptr, " ");
            int8_t pri = settingsMgr.s.ntfyPriActivations;
            if (pri > 0 && srcW) {
                ntfy.notify(pri, "Siren activated",
                    String(modeW ? modeW : "?") + " — activated from " + srcW, "rotating_light");
            }
        } else if (!strcmp(tok, "STOPPED")) {
            if (settingsMgr.s.ntfyPriStop > 0) {
                char* modeW = strtok(nullptr, " ");
                ntfy.notify(settingsMgr.s.ntfyPriStop, "Siren stopped",
                    String(modeW ? modeW : "?") + " — cycle completed", "white_check_mark");
            }
        } else if (!strcmp(tok, "STOP")) {
            if (settingsMgr.s.ntfyPriStop > 0) {
                char* srcW = strtok(nullptr, " ");
                ntfy.notify(settingsMgr.s.ntfyPriStop, "Stop command", String("Stop activated from ") + (srcW ? srcW : "?"));
            }
        } else if (!strcmp(tok, "LOCKEDPRESS")) {
            if (settingsMgr.s.ntfyPriLockedPress > 0) {
                char* btn = strtok(nullptr, " ");
                ntfy.notify(settingsMgr.s.ntfyPriLockedPress, "Locked button pressed",
                    String(btn ? btn : "?") + " pressed while locked out", "warning");
            }
        } else if (!strcmp(tok, "STARTUP")) {
            if (settingsMgr.s.ntfyPriBoot > 0) {
                ntfy.notify(settingsMgr.s.ntfyPriBoot, "Main board started up", "Hurricane Controls board has booted.");
            }
        } else if (!strcmp(tok, "STATUS")) {
            if (settingsMgr.s.ntfyPriScheduledStatus > 0) {
                // "KEY=VALUE" tokens, order-independent, any subset — the
                // main board only sends the ones its Status Broadcast
                // toggles have enabled (see src/weather_link.h's
                // sendSxStatus()), so build the message from whichever
                // keys actually showed up rather than assuming a fixed set.
                const char* mode = nullptr; const char* lock = nullptr;
                const char* up = nullptr;   const char* temp = nullptr;
                const char* wifi = nullptr; const char* time_ = nullptr;
                const char* lastRun = nullptr; const char* alerts = nullptr;
                char* kv;
                while ((kv = strtok(nullptr, " ")) != nullptr) {
                    char* eq = strchr(kv, '=');
                    if (!eq) continue;
                    *eq = '\0';
                    const char* val = eq + 1;
                    if      (!strcmp(kv, "MODE"))    mode = val;
                    else if (!strcmp(kv, "LOCK"))    lock = val;
                    else if (!strcmp(kv, "UP"))      up = val;
                    else if (!strcmp(kv, "TEMP"))    temp = val;
                    else if (!strcmp(kv, "WIFI"))    wifi = val;
                    else if (!strcmp(kv, "TIME"))    time_ = val;
                    else if (!strcmp(kv, "LASTRUN")) lastRun = val;
                    else if (!strcmp(kv, "ALERTS"))  alerts = val;
                }
                String parts;
                auto add = [&](const String& p) {
                    if (parts.length()) parts += " — ";
                    parts += p;
                };
                if (mode) add(mode);
                if (lock) add(String("local controls ") + (lock[0] == '1' ? "LOCKED" : "UNLOCKED"));
                if (up) {
                    uint32_t upSec = strtoul(up, nullptr, 10);
                    char upBuf[24];
                    snprintf(upBuf, sizeof(upBuf), "%lud %luh %lum",
                        (unsigned long)(upSec / 86400), (unsigned long)((upSec % 86400) / 3600),
                        (unsigned long)((upSec % 3600) / 60));
                    add(String("uptime ") + upBuf);
                }
                if (temp) add(String(temp) + "F");
                if (wifi) add(String("wifi ") + (wifi[0] == '1' ? "ok" : "down"));
                if (time_) {
                    time_t epoch = (time_t)strtoul(time_, nullptr, 10);
                    char tbuf[16];
                    strftime(tbuf, sizeof(tbuf), "%H:%M:%S", localtime(&epoch));
                    add(String("clock ") + tbuf);
                }
                if (lastRun) add(String("last run ") + lastRun);
                if (alerts) {
                    // Underscores stand in for spaces on the wire (event
                    // names like "Tornado Warning" would otherwise break
                    // the space-tokenized format) — undo it for display.
                    String a = alerts;
                    a.replace('_', ' ');
                    add(String("alerts ") + a);
                }
                if (parts.length())
                    ntfy.notify(settingsMgr.s.ntfyPriScheduledStatus, "Main board status", parts);
            }
        }
    }

    // Despite the name, one line this recognizes isn't a reply to anything
    // this board sent: a bare "REBOOT" is an unprompted command from the
    // main board (see src/weather_link.h's requestReboot(), sent for the
    // mesh "SIREN WXREBOOT" command) — the only main->WW direction on this
    // otherwise WW-initiated link.
    void handleReply(char* line) {
        while (*line == ' ') line++;
        size_t len = strlen(line);
        while (len > 0 && line[len - 1] == ' ') line[--len] = '\0';
        if (!len) return;
        Serial.print("Main board reply: ");
        Serial.println(line);
        digitalWrite(STATUS_LED, LOW);
        if (!strcasecmp(line, "OK: pong") || !strcasecmp(line, "OK: pong 2")) {
            CtrlLock lock;
            sirenLegacyProtocol_ = !strcasecmp(line, "OK: pong");
            if (linkTestInProgress_) {
                linkTestInProgress_ = false;
                everTestedLink_     = true;
                linkOk_             = true;
                linkDetail_         = "Status OK";
            }
        } else if (!strncasecmp(line, "ACK ", 4)) {
            handleAck(line);
        } else if (!strncasecmp(line, "SX ", 3)) {
            handleSxEvent(line + 3);
        } else if (!strcasecmp(line, "REBOOT")) {
            Serial.println("Main board requested a reboot — restarting");
            delay(100);
            ESP.restart();
        }
    }

    void checkLinkTestTimeout() {
        CtrlLock lock;
        if (!linkTestInProgress_) return;
        if (millis() - linkTestSentMs_ < LINK_TEST_TIMEOUT_MS) return;
        linkTestInProgress_ = false;
        everTestedLink_     = true;
        linkOk_             = false;
        linkDetail_         = "No response from main board — check wiring/baud rate (UART1, pins 16/17 by default)";
    }

    static uint32_t nowEpoch() {
        time_t t = time(nullptr);
        return (t > 1000000000UL) ? (uint32_t)t : 0; // 0 = not yet NTP-synced
    }
};

extern NwsClient nwsClient;
