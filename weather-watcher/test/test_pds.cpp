// Host-side unit test for src/pds.h (no Arduino needed).
//   g++ -std=c++17 -Wall -Wextra -Werror -Isrc test/test_pds.cpp -o /tmp/test_pds && /tmp/test_pds
#include <cstdio>
#include <cstring>
#include "pds.h"

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::printf("FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while (0)

// Trimmed from real NWS products (a PDS Tornado Warning and a PDS Tornado Watch).
static const char* PDS_WARNING =
    "BULLETIN - EAS ACTIVATION REQUESTED Tornado Warning National Weather Service JACKSON KY\n\n"
    "* At 1107 PM EDT, a confirmed large and extremely dangerous tornado was located over Ruth, or near Somerset, moving east at 45 mph.\n\n"
    "This is a PARTICULARLY DANGEROUS SITUATION. TAKE COVER NOW!\n\nHAZARD...Damaging tornado.\n\n"
    "TORNADO...OBSERVED TORNADO DAMAGE THREAT...CONSIDERABLE MAX HAIL SIZE...2.00 IN\n";
static const char* PDS_WATCH =
    "URGENT - IMMEDIATE BROADCAST REQUESTED Tornado Watch Number 222 NWS Storm Prediction Center Norman OK\n\n"
    "* Tornado Watch for portions of Northeast Kansas Southeast Nebraska\n\n"
    "...THIS IS A PARTICULARLY DANGEROUS SITUATION...\n\n"
    "* Primary threats include... Several tornadoes and a few intense tornadoes likely\n";
static const char* PLAIN_WATCH =
    "The NWS Storm Prediction Center has issued a Tornado Watch for portions of Texas. "
    "Persons in these areas should be on the lookout for threatening weather conditions.\n";
static const char* PLAIN_WARNING =
    "At 1107 PM CDT, a severe thunderstorm was located near Weatherford, moving east at 30 mph. "
    "This is a dangerous situation for anyone outdoors. Hazard...60 mph wind gusts.\n";

int main() {
    CHECK(pds::textHasPds(PDS_WARNING));
    CHECK(pds::textHasPds(PDS_WATCH));
    CHECK(!pds::textHasPds(PLAIN_WATCH));
    CHECK(!pds::textHasPds(PLAIN_WARNING));              // "dangerous situation" alone is not PDS
    CHECK(pds::textHasPds("this is a particularly dangerous situation"));    // any capitalization
    CHECK(pds::textHasPds("Particularly Dangerous Situation"));
    CHECK(pds::textHasPds("PARTICULARLY DANGEROUS SITUATION"));              // phrase is the whole text
    CHECK(!pds::textHasPds("PARTICULARLY DANGEROUS SITUATIO"));              // truncated
    CHECK(pds::textHasPds("PARTICULARLY  DANGEROUS SITUATION"));             // extra spaces are fine
    CHECK(pds::textHasPds("This is a PARTICULARLY DANGEROUS\nSITUATION. TAKE COVER NOW!"));   // hard-wrapped line
    CHECK(pds::textHasPds("This is a PARTICULARLY\n  DANGEROUS\r\n  SITUATION."));
    CHECK(!pds::textHasPds("PARTICULARLYDANGEROUS SITUATION"));              // no space at all: not the phrase
    CHECK(!pds::textHasPds("PARTICULARLY DANGEROUS"));
    CHECK(!pds::textHasPds(""));
    CHECK(!pds::textHasPds(nullptr));
    CHECK(pds::textHasPds("PARTICULARLY PARTICULARLY DANGEROUS SITUATION"));   // restart after a partial match

    CHECK(pds::alertIsPds(PDS_WATCH, nullptr, nullptr));
    CHECK(pds::alertIsPds("", "PDS... PARTICULARLY DANGEROUS SITUATION", ""));
    CHECK(pds::alertIsPds(nullptr, nullptr, "particularly dangerous situation tornado watch"));
    CHECK(!pds::alertIsPds(PLAIN_WATCH, "Tornado Watch issued", "TORNADO WATCH 222 IN EFFECT"));
    CHECK(!pds::alertIsPds(nullptr, nullptr, nullptr));

    CHECK(!pds::canAffordDescription(0));
    CHECK(!pds::canAffordDescription(pds::MIN_FREE_HEAP_FOR_DESCRIPTION - 1));
    CHECK(pds::canAffordDescription(pds::MIN_FREE_HEAP_FOR_DESCRIPTION));

    if (failures) { std::printf("%d FAILED\n", failures); return 1; }
    std::printf("pds: all checks passed\n");
    return 0;
}
