// Host-side unit test for src/led_pattern.h (no Arduino needed).
//   g++ -std=c++17 -Wall -Wextra -I../src test_led_pattern.cpp -o /tmp/test_led_pattern && /tmp/test_led_pattern
#include <cstdio>
#include "led_pattern.h"

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while (0)
using L = HeartbeatLevel;

// Ticks the LED each millisecond over [from, to) and counts the off->on edges.
static int flashesIn(HeartbeatLed& led, L level, uint32_t from, uint32_t to) {
    int n = 0;
    bool was = false;
    for (uint32_t t = from; t != to; t++) {
        const bool on = led.update(t, level);
        if (on && !was) n++;
        was = on;
    }
    return n;
}

int main() {
    { // normal: nothing for 30 s, then one flash per 30 s
        HeartbeatLed led; led.reset(0);
        CHECK(flashesIn(led, L::NORMAL, 0, 29999) == 0);
        CHECK(flashesIn(led, L::NORMAL, 29999, 59999) == 1);
        CHECK(flashesIn(led, L::NORMAL, 59999, 89999) == 1);
    }
    const struct { L level; int n; } groups[] = { {L::FAULT, 2}, {L::WATCH, 3}, {L::WARNING, 5} };
    for (const auto& g : groups) { // shown at once, then repeated every 30 s
        HeartbeatLed led; led.reset(0);
        CHECK(flashesIn(led, g.level, 1000, 31000) == g.n);
        CHECK(flashesIn(led, g.level, 31000, 61000) == g.n);
    }
    { // a siren alert flashes continuously
        HeartbeatLed led; led.reset(0);
        CHECK(flashesIn(led, L::SIREN_ALERT, 0, 60000) == 300);
    }
    { // when it clears, back to the single blip after a full period
        HeartbeatLed led; led.reset(0);
        flashesIn(led, L::SIREN_ALERT, 0, 5000);
        CHECK(flashesIn(led, L::NORMAL, 5000, 30000) == 0);
        CHECK(flashesIn(led, L::NORMAL, 30000, 60000) == 1);
    }
    { // survives the millis() rollover
        HeartbeatLed led; led.reset(0xFFFFF000u);
        CHECK(flashesIn(led, L::WATCH, 0xFFFFF000u, 0xFFFFF000u + 30000u) == 3);
    }
    if (failures) { std::printf("%d check(s) FAILED\n", failures); return 1; }
    std::printf("led_pattern: all checks passed\n");
    return 0;
}
