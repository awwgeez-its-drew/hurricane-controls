'use strict';
// "Is there a newer Windows release?" Asks GitHub's public releases list and compares versions.
// Pure logic plus an injected fetch, so it is unit-tested off Windows. Nothing is downloaded or
// installed: the app only tells you a newer one exists and opens its release page.
const REPO = 'awwgeez-its-drew/hurricane-controls';
const TAG_PREFIX = 'dashboard-v';
const API = `https://api.github.com/repos/${REPO}/releases?per_page=30`;
const PAGE_PREFIX = `https://github.com/${REPO}/`;

function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? [+m[1], +m[2], +m[3]] : null;
}
function cmp(a, b) { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; }

/** Newest published (non-draft, non-prerelease) dashboard release in a GitHub releases list, or null. */
function pickLatest(releases) {
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    if (!r || r.draft || r.prerelease || typeof r.tag_name !== 'string' || !r.tag_name.startsWith(TAG_PREFIX)) continue;
    const v = parse(r.tag_name.slice(TAG_PREFIX.length));
    if (!v) continue;
    if (!best || cmp(v, best.v) > 0) best = { v, version: v.join('.'), url: r.html_url, tag: r.tag_name };
  }
  return best;
}

/** Only ever open a page on this project's own GitHub repository. */
function safeUrl(u) { return typeof u === 'string' && u.startsWith(PAGE_PREFIX) && !/\s/.test(u) ? u : PAGE_PREFIX + 'releases'; }

async function checkForUpdate(current, fetchFn = fetch, url = API) {
  const cur = parse(current);
  try {
    const res = await fetchFn(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'HurricaneControlsDashboard' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { ok: false, current, error: res.status === 403 ? 'GitHub is limiting requests right now - try again later' : 'GitHub answered HTTP ' + res.status };
    const latest = pickLatest(await res.json());
    if (!latest) return { ok: true, current, available: false, latest: current, url: PAGE_PREFIX + 'releases' };
    return { ok: true, current, latest: latest.version, available: !!cur && cmp(parse(latest.version), cur) > 0, url: safeUrl(latest.url) };
  } catch (e) {
    return { ok: false, current, error: 'Could not reach GitHub (' + ((e && e.message) || e) + ')' };
  }
}

module.exports = { parse, cmp, pickLatest, safeUrl, checkForUpdate, PAGE_PREFIX };
