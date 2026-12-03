#pragma once
// "Particularly Dangerous Situation" (PDS) detection. NWS puts that wording in the text of
// watches and warnings that need extra emphasis, e.g. a Tornado Warning's
// "This is a PARTICULARLY DANGEROUS SITUATION. TAKE COVER NOW!" and a Tornado Watch's
// "...THIS IS A PARTICULARLY DANGEROUS SITUATION...". There is no structured PDS field, so we
// look for the phrase. Pure functions (no Arduino), unit-tested by test/test_pds.cpp.
#include <cstddef>
#include <cstdint>
#include <cctype>

namespace pds {

constexpr const char* PHRASE = "PARTICULARLY DANGEROUS SITUATION";

// True if `text` contains the phrase, in any capitalization. Null / empty is false.
inline bool textHasPds(const char* text) {
    if (!text || !*text) return false;
    const size_t n = 32;                       // strlen(PHRASE)
    for (const char* p = text; *p; ++p) {
        size_t i = 0;
        while (i < n && p[i] && std::toupper((unsigned char)p[i]) == PHRASE[i]) ++i;
        if (i == n) return true;
        if (!p[i]) return false;               // ran out of text mid-match: nothing later can match either
    }
    return false;
}

// Any of an alert's text fields carrying the phrase marks it PDS.
inline bool alertIsPds(const char* description, const char* headline, const char* nwsHeadline) {
    return textHasPds(description) || textHasPds(headline) || textHasPds(nwsHeadline);
}

// An alert's `description` can run to several KB (a watch is ~2.5 KB) and the poll parses the
// whole response into RAM next to a live TLS session, so only ask for it while there is plenty
// of free heap. When this says no, the poll runs without descriptions and keeps each alert's
// previous PDS flag instead (see nws_client.h), so the label never flickers.
constexpr uint32_t MIN_FREE_HEAP_FOR_DESCRIPTION = 70000;
inline bool canAffordDescription(uint32_t freeHeapBytes) { return freeHeapBytes >= MIN_FREE_HEAP_FOR_DESCRIPTION; }

}  // namespace pds
