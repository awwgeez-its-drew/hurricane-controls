// Host-side unit test for src/poll_rate.h (no Arduino needed).
//   g++ -std=c++17 -Wall -Wextra -I../src test_poll_rate.cpp -o /tmp/test_poll_rate && /tmp/test_poll_rate
#include <cstdio>
#include "poll_rate.h"

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while (0)

int main() {
    const PollRates both = { 120, true, 60, true, 30 };
    CHECK(choosePollRate(both, false, false).sec == 120);
    CHECK(choosePollRate(both, true,  false).sec == 60);
    CHECK(choosePollRate(both, false, true).sec  == 30);
    CHECK(choosePollRate(both, true,  true).tier == PollTier::WARNING);

    const PollRates off = { 120, false, 60, false, 30 };
    CHECK(choosePollRate(off, true, true).sec == 120);

    const PollRates watchOnly = { 120, true, 60, false, 30 };
    CHECK(choosePollRate(watchOnly, false, true).sec == 60);   // a warning is at least as urgent as a watch

    const PollRates warnOnly = { 120, false, 60, true, 30 };
    CHECK(choosePollRate(warnOnly, true, false).sec == 120);

    const PollRates slow = { 45, true, 300, true, 600 };        // a "faster" tier never slows polling
    CHECK(choosePollRate(slow, true, true).sec == 45);
    CHECK(choosePollRate(slow, true, true).tier == PollTier::NORMAL);

    if (failures) { std::printf("%d check(s) FAILED\n", failures); return 1; }
    std::printf("poll_rate: all checks passed\n");
    return 0;
}
