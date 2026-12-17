#pragma once
#include <stdint.h>

// The idle status-LED "heartbeat". While the siren is idle the LED flashes a
// group every 30 s, and the number of flashes says what the board knows:
//
//   1  all normal
//   2  fault (Weather Watcher failing to poll / gone quiet, or home Wi-Fi down)
//   3  tornado or severe thunderstorm watch
//   5  warning that has not sounded the siren
//   continuous fast flashing: a warning that did sound the siren is still active
//
// Listed lowest to highest: when several apply, the highest one shows.
// Free of Arduino types so it can be unit-tested on a PC (test/test_led_pattern.cpp).
enum class HeartbeatLevel : uint8_t { NORMAL, FAULT, WATCH, WARNING, SIREN_ALERT };

class HeartbeatLed {
public:
    static constexpr uint32_t PERIOD_MS    = 30000; // start of one group to the next
    static constexpr uint32_t SINGLE_ON_MS = 150;   // the normal one-flash blip
    static constexpr uint32_t FLASH_ON_MS  = 100;   // flashes in a group, and continuous
    static constexpr uint32_t FLASH_OFF_MS = 150;
    static constexpr uint32_t CONT_OFF_MS  = 100;

    // Call when the siren returns to idle: the next normal blip is one period away.
    void reset(uint32_t now) {
        startMs_ = now;
        inGroup_ = false;
        level_   = HeartbeatLevel::NORMAL;
    }

    // Returns whether the LED should be lit right now.
    bool update(uint32_t now, HeartbeatLevel level) {
        if (level != level_) {
            // A more serious state shows at once instead of up to 30 s later;
            // dropping back just waits for the next period.
            const bool raised = level > level_;
            level_   = level;
            inGroup_ = raised;
            if (raised) startMs_ = now;
        }
        if (level_ == HeartbeatLevel::SIREN_ALERT)
            return (now - startMs_) % (FLASH_ON_MS + CONT_OFF_MS) < FLASH_ON_MS;

        if (!inGroup_) {
            if (now - startMs_ < PERIOD_MS) return false;
            startMs_ = now;
            inGroup_ = true;
        }
        const uint32_t onMs = level_ == HeartbeatLevel::NORMAL ? SINGLE_ON_MS : FLASH_ON_MS;
        const uint32_t step = onMs + FLASH_OFF_MS;
        const uint32_t t    = now - startMs_;
        if (t >= flashes(level_) * step) { inGroup_ = false; return false; }
        return t % step < onMs;
    }

    static uint32_t flashes(HeartbeatLevel l) {
        switch (l) {
        case HeartbeatLevel::FAULT:   return 2;
        case HeartbeatLevel::WATCH:   return 3;
        case HeartbeatLevel::WARNING: return 5;
        default:                      return 1;
        }
    }

private:
    uint32_t       startMs_ = 0;
    bool           inGroup_ = false;
    HeartbeatLevel level_   = HeartbeatLevel::NORMAL;
};
