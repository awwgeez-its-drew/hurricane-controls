#pragma once
#include <stdint.h>

// Debounces NWS poll failures so a brief hiccup doesn't produce notifications.
//
//   * A "polling failing" notice is raised only after NOTIFY_AFTER consecutive
//     failed poll attempts (default 3).
//   * A "polling restored" notice is raised on the FIRST successful poll after
//     that - and only if the failing notice was actually raised. A blip of one
//     or two failures that clears on its own produces no notifications at all,
//     not an orphaned "restored".
//
// The same threshold decides when a poll error is reported to the main board
// (confirmedBad()), so the Meshtastic "WEATHER WATCHER ERROR / RECOVERED"
// messages follow the same rule as the ntfy pushes.
//
// Deliberately free of Arduino types so it can be unit-tested on a PC
// (weather-watcher/test/test_poll_fault.cpp).
struct PollFaultTracker {
    static constexpr uint8_t NOTIFY_AFTER = 3;

    enum class Notice : uint8_t { NONE, FAILING, RESTORED };

    // Feed every poll outcome. Returns the notice (if any) to send for it.
    // Counts every failed attempt, including ones that are waiting out a
    // Retry-After (429/503) - unlike the backoff counter, which skips those.
    Notice onResult(bool ok) {
        if (ok) {
            const bool wasNotified = notified_;
            lastRecoveredAfter_ = streak_;
            streak_   = 0;
            notified_ = false;
            return wasNotified ? Notice::RESTORED : Notice::NONE;
        }
        if (streak_ < 255) streak_++;
        if (streak_ >= NOTIFY_AFTER && !notified_) {
            notified_ = true;
            return Notice::FAILING;
        }
        return Notice::NONE;
    }

    // The caller could not actually send the FAILING notice (e.g. notifications
    // are switched off right now). Forget it, so a later success does not send
    // a "restored" for a failure nobody was told about.
    void failingNoticeNotSent() { notified_ = false; }

    uint8_t streak()             const { return streak_; }
    bool    confirmedBad()       const { return streak_ >= NOTIFY_AFTER; }
    uint8_t lastRecoveredAfter() const { return lastRecoveredAfter_; }  // failed attempts before the latest success

private:
    uint8_t streak_              = 0;
    bool    notified_            = false;
    uint8_t lastRecoveredAfter_  = 0;
};
