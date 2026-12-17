#pragma once
#include <stdint.h>

// How often to poll NWS, given what is in effect right now. A watch or warning
// only ever speeds polling up: a faster tier set slower than the normal
// interval is ignored. A warning also gets the watch rate if that is the
// faster of the two (or the only one switched on).
//
// Free of Arduino types so it can be unit-tested on a PC
// (weather-watcher/test/test_poll_rate.cpp).
enum class PollTier : uint8_t { NORMAL, WATCH, WARNING };

struct PollRates {
    uint32_t normalSec;
    bool     watchEnabled;
    uint32_t watchSec;
    bool     warningEnabled;
    uint32_t warningSec;
};

struct PollChoice {
    uint32_t sec;
    PollTier tier;  // which setting produced sec
};

inline PollChoice choosePollRate(const PollRates& r, bool watchActive, bool warningActive) {
    PollChoice c = { r.normalSec, PollTier::NORMAL };
    if (r.watchEnabled && (watchActive || warningActive) && r.watchSec < c.sec)
        c = { r.watchSec, PollTier::WATCH };
    if (r.warningEnabled && warningActive && r.warningSec < c.sec)
        c = { r.warningSec, PollTier::WARNING };
    return c;
}
