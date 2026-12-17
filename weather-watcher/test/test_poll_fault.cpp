// Host-side unit test for src/poll_fault.h (no Arduino needed).
//   g++ -std=c++17 -Wall -Wextra -I../src test_poll_fault.cpp -o /tmp/test_poll_fault && /tmp/test_poll_fault
#include <cstdio>
#include <cstdlib>
#include "poll_fault.h"

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while (0)
using N = PollFaultTracker::Notice;

int main() {
    { // 1 or 2 failures then success: no notices at all (the whole point: less noise)
        PollFaultTracker t;
        CHECK(t.onResult(false) == N::NONE); CHECK(!t.confirmedBad());
        CHECK(t.onResult(false) == N::NONE); CHECK(!t.confirmedBad());
        CHECK(t.onResult(true)  == N::NONE);   // no orphaned "restored"
        CHECK(t.streak() == 0);
    }
    { // the 3rd consecutive failure raises FAILING exactly once
        PollFaultTracker t;
        CHECK(t.onResult(false) == N::NONE);
        CHECK(t.onResult(false) == N::NONE);
        CHECK(t.onResult(false) == N::FAILING); CHECK(t.confirmedBad());
        for (int i = 0; i < 50; i++) CHECK(t.onResult(false) == N::NONE);   // a long outage stays quiet
        CHECK(t.confirmedBad());
    }
    { // ONE successful poll restores, once; and only after FAILING was raised
        PollFaultTracker t;
        for (int i = 0; i < 3; i++) t.onResult(false);
        CHECK(t.onResult(true) == N::RESTORED);
        CHECK(t.lastRecoveredAfter() == 3);
        CHECK(!t.confirmedBad());
        CHECK(t.onResult(true) == N::NONE);   // further successes are silent
    }
    { // a success in the middle resets the count: 2 fail, ok, 2 fail => still nothing
        PollFaultTracker t;
        t.onResult(false); t.onResult(false); t.onResult(true);
        CHECK(t.onResult(false) == N::NONE); CHECK(t.onResult(false) == N::NONE);
        CHECK(t.onResult(false) == N::FAILING);   // 3 in a row since the success
    }
    { // a second outage notifies again (the cycle re-arms)
        PollFaultTracker t;
        for (int i = 0; i < 3; i++) t.onResult(false);
        t.onResult(true);
        for (int i = 0; i < 2; i++) CHECK(t.onResult(false) == N::NONE);
        CHECK(t.onResult(false) == N::FAILING);
        CHECK(t.onResult(true) == N::RESTORED);
    }
    { // notices that could not be sent are not "restored" later
        PollFaultTracker t;
        for (int i = 0; i < 3; i++) t.onResult(false);   // FAILING returned on the 3rd
        t.failingNoticeNotSent();
        CHECK(t.onResult(true) == N::NONE);
    }
    { // counter saturates instead of wrapping to 0 (which would fake a recovery of the streak)
        PollFaultTracker t;
        for (int i = 0; i < 1000; i++) t.onResult(false);
        CHECK(t.streak() == 255); CHECK(t.confirmedBad());
        CHECK(t.onResult(false) == N::NONE);
        CHECK(t.onResult(true) == N::RESTORED);
    }
    { // the threshold is adjustable
        PollFaultTracker t;
        CHECK(t.onResult(false, 1) == N::FAILING); CHECK(t.confirmedBad());
        CHECK(t.onResult(true, 1)  == N::RESTORED);
        for (int i = 0; i < 4; i++) CHECK(t.onResult(false, 5) == N::NONE);
        CHECK(!t.confirmedBad());
        CHECK(t.onResult(false, 5) == N::FAILING);
        CHECK(t.onResult(false, 10) == N::NONE);
        CHECK(t.confirmedBad());                 // raising it mid-outage doesn't un-report the outage
    }
    if (failures) { std::printf("%d check(s) FAILED\n", failures); return 1; }
    std::printf("poll_fault: all checks passed\n");
    return 0;
}
