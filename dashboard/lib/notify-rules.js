'use strict';
// Decides WHEN the Windows app raises a system notification. Pure logic (no Electron), fed
// the same state snapshots the window receives, so it is unit-tested off Windows.
//
// Rules of thumb:
//  * The first reading of anything is a silent baseline - starting the app (or a board coming
//    back after an outage) never announces what was already true.
//  * A board is only "offline" after 3 failed polls in a row, and "back online" after one
//    success, so a Wi-Fi blip doesn't flood you (same rule the boards use for ntfy).
//  * Each problem is announced once, and its recovery once.
//
// update(snap, now) returns events [{cat, title, body}] where cat is one of
//   siren | alerts | boards | problems   (the checkboxes on the System page).
const NAMES = { siren: 'Siren Controller', ww: 'Weather Watcher' };
const FAILS_TO_OFFLINE = 3;
const NWS_PROBLEM_MS = 60 * 1000;
const TEST_MODE_MS = 10 * 60 * 1000;
const MODE_NAMES = { wail: 'Wail', attack: 'Attack', fastwail: 'Fast Wail', manual: 'Manual', growl: 'Growl' };

const modeName = (m) => MODE_NAMES[m] || (String(m || '').charAt(0).toUpperCase() + String(m || '').slice(1));
// NWS issues a Tornado Emergency as a Tornado Warning carrying the CATASTROPHIC damage tag.
const alertName = (a) => ((a.tag === 'CATASTROPHIC' && /^tornado warning$/i.test(a.event || '')) ? 'Tornado Emergency' : (a.event || 'Alert'));
// PDS ("Particularly Dangerous Situation") is shown in addition to the usual name.
const labelOf = (a) => (a.pds ? 'PDS ' : '') + alertName(a);
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

class NotifyEngine {
  constructor() {
    this.board = { siren: this._fresh(), ww: this._fresh() };
  }
  _fresh() {
    return { offNotified: false, authNotified: false, mode: undefined, locked: undefined, testSince: 0, testWarned: false,
      alerts: undefined, apiSince: 0, apiWarned: false };
  }
  // A board that went away re-baselines when it returns (we can't know what changed meanwhile).
  _rebaseline(b) { b.mode = undefined; b.locked = undefined; b.testSince = 0; b.alerts = undefined; b.apiSince = 0; }

  update(snap, now = Date.now()) {
    const ev = [];
    for (const id of ['siren', 'ww']) {
      const s = snap && snap[id];
      if (!s || s.conn === 'unconfigured') continue;
      const b = this.board[id];
      const name = NAMES[id];

      if (s.conn === 'auth-error') {
        if (!b.authNotified) { b.authNotified = true; ev.push({ cat: 'boards', title: name + ' rejected the saved password', body: 'Update it under Connections & System. Monitoring is paused until you do.' }); }
        this._rebaseline(b);
        continue;
      }
      if (s.conn !== 'online') {
        if ((s.fails || 0) >= FAILS_TO_OFFLINE && !b.offNotified) {
          b.offNotified = true;
          ev.push({ cat: 'boards', title: name + ' is offline', body: (s.error ? s.error + '. ' : '') + 'The app will keep trying and tell you when it is back.' });
        }
        if (b.offNotified) this._rebaseline(b);
        continue;
      }
      // online
      if (b.offNotified) { b.offNotified = false; ev.push({ cat: 'boards', title: name + ' is back online', body: 'Connection restored.' }); }
      b.authNotified = false;
      const st = s.data && s.data.status;
      if (!st) continue;
      if (id === 'siren') this._siren(b, st, now, ev);
      else this._ww(b, st, now, ev);
    }
    return ev;
  }

  _siren(b, st, now, ev) {
    const mode = String(st.mode || 'idle');
    if (b.mode !== undefined && mode !== b.mode) {
      if (b.mode === 'idle') ev.push({ cat: 'siren', title: 'Siren started: ' + modeName(mode), body: 'The siren is running.' });
      else if (mode === 'idle') ev.push({ cat: 'siren', title: 'Siren stopped', body: 'It was running ' + modeName(b.mode) + '.' });
      else ev.push({ cat: 'siren', title: 'Siren mode changed: ' + modeName(mode), body: 'It was ' + modeName(b.mode) + '.' });
    }
    b.mode = mode;

    const locked = !!st.btnLocked;
    if (b.locked !== undefined && locked && !b.locked && !st.testMode) {
      ev.push({ cat: 'problems', title: 'Siren panel controls locked', body: 'The buttons on the siren controller itself are locked out.' });
    }
    b.locked = locked;

    if (st.testMode) {
      if (!b.testSince) b.testSince = now;
      if (!b.testWarned && now - b.testSince >= TEST_MODE_MS) {
        b.testWarned = true;
        ev.push({ cat: 'problems', title: 'TEST MODE is still on', body: 'The siren controller has been in TEST MODE for 10 minutes. Real alerts will not sound the siren while it is on.' });
      }
    } else { b.testSince = 0; b.testWarned = false; }
  }

  _ww(b, st, now, ev) {
    const list = Array.isArray(st.currentAlerts) ? st.currentAlerts : [];
    const cur = new Map(list.map((a) => [String(a.id || a.event), a]));
    if (b.alerts !== undefined) {
      for (const [k, a] of cur) if (!b.alerts.has(k)) ev.push({ cat: 'alerts', title: 'New alert: ' + labelOf(a), body: clip(a.headline || a.areaDesc, 160) });
      for (const [k, a] of b.alerts) if (!cur.has(k)) ev.push({ cat: 'alerts', title: 'Alert ended: ' + labelOf(a), body: clip(a.areaDesc, 160) });
    }
    b.alerts = cur;

    if (st.apiGreen === false) {
      if (!b.apiSince) b.apiSince = now;
      if (!b.apiWarned && now - b.apiSince >= NWS_PROBLEM_MS) {
        b.apiWarned = true;
        ev.push({ cat: 'problems', title: 'Weather Watcher cannot get NWS data', body: clip(st.apiDetail, 160) || 'Alerts may be delayed until it recovers.' });
      }
    } else if (st.apiGreen === true) {
      if (b.apiWarned) ev.push({ cat: 'problems', title: 'Weather Watcher is getting NWS data again', body: 'Polling restored.' });
      b.apiSince = 0; b.apiWarned = false;
    }
  }
}

module.exports = { NotifyEngine, alertName, modeName };
