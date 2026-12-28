// The phone-side twin of dashboard/main.js + preload.js: implements the `window.hc` API the shared
// UI (dashboard/renderer/*) talks to, but in the WebView and on top of injected platform pieces:
//
//   transport  { request({method,url,headers,body,timeout}) -> {status,headers,text} }   (native HTTP)
//   secure     { get(key), set(key,value), remove(key) }                                (Android Keystore)
//   biometric  { check() -> {available}, authenticate(reason) -> {ok,reason?,message?} }
//
// Injecting them keeps this file free of Capacitor imports, so it runs unchanged in the test
// harness. Enforcement of "what needs unlocking" is here (not in the UI), as on Windows.

import { BoardClient, normalizeHost } from './board-client.js';
import gateModule from '../../dashboard/lib/auth-gate.js';

const { AuthGate, protectedReason } = gateModule;

// Factory defaults from the firmware. Offered only as a pre-filled form on first run: nothing is
// saved or sent until the user presses "Save & connect".
export const FACTORY_DEFAULTS = {
  siren: { host: 'hurricane.local', password: 'Siren123!' },
  ww: { host: 'weather-watcher.local', password: 'Weather123!' },
};
const BOARDS = { siren: 'siren', ww: 'ww' };
// Only the routes the two firmwares actually expose (same list as the Windows app).
const PATHS = {
  siren: /^\/(status|alerts|settings-data|wifi-data|log|cmd|password|ap-password|restart|pub-status)$/,
  ww: /^\/(status-data|settings-data|wifi-data|ntfy-status|ntfy-test|ntfy-token|location-data|test-link|password|ap-password|restart)$/,
};
const CONFIG_KEY = 'config';

/** Map a biometric/credential failure to the gate's result shape. Always fails closed. */
export function mapBiometryError(code, message) {
  const c = String(code || '');
  if (['userCancel', 'systemCancel', 'appCancel', 'userFallback'].includes(c)) {
    return { ok: false, reason: 'cancelled', message: 'Unlock was cancelled - nothing was sent' };
  }
  if (c === 'authenticationFailed') return { ok: false, reason: 'denied', message: 'That did not match - nothing was sent' };
  if (c === 'biometryLockout') {
    return { ok: false, reason: 'denied', message: 'Too many attempts - unlock the phone with your PIN or pattern, then try again' };
  }
  if (['passcodeNotSet', 'noDeviceCredential', 'biometryNotEnrolled', 'biometryNotAvailable'].includes(c)) {
    return { ok: false, reason: 'unavailable', message: 'Set a screen lock (PIN, pattern or fingerprint) in Android settings first' };
  }
  return { ok: false, reason: 'unavailable', message: 'Unlock is unavailable' + (message ? ': ' + message : '') };
}

export function createHc({ transport, secure, biometric, platform = 'android', version = '0.0.0', now = Date.now }) {
  let cfg = {
    siren: { host: '', password: '' }, ww: { host: '', password: '' },
    security: { requireAuth: true, method: 'auto' },
  };
  const clients = {};
  const listeners = new Set();
  let pushTimer = null;
  let authAvailable = true;           // until we know otherwise: fail closed
  let paused = false;

  // ── gate ──────────────────────────────────────────────────────────────────
  const gate = new AuthGate({
    required: () => cfg.security.requireAuth && authAvailable,
    verify: (reason) => biometric.authenticate('Unlock to ' + reason),
    now,
  });
  gate.onChange = () => schedulePush();
  const denied = (r) => ({ status: 0, error: r.message, code: 'AUTH_DENIED' });

  // ── persistence ───────────────────────────────────────────────────────────
  async function load() {
    try {
      const raw = await secure.get(CONFIG_KEY);
      if (raw) {
        const j = JSON.parse(raw);
        for (const id of Object.keys(BOARDS)) {
          if (j[id]) cfg[id] = { host: normalizeHost(j[id].host), password: j[id].password || '' };
        }
        if (j.security && typeof j.security.requireAuth === 'boolean') cfg.security.requireAuth = j.security.requireAuth;
      }
    } catch (_) { /* first run or unreadable: start empty */ }
  }
  const save = () => secure.set(CONFIG_KEY, JSON.stringify(cfg));

  // ── clients + state push ──────────────────────────────────────────────────
  function snapshotAll() {
    const out = {};
    for (const id of Object.keys(clients)) out[id] = clients[id].snapshot();
    out.auth = { ...gate.snapshot(), required: !!(cfg.security.requireAuth && authAvailable), available: authAvailable,
      enabled: cfg.security.requireAuth, method: 'auto' };
    return out;
  }
  function schedulePush() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => { pushTimer = null; const s = snapshotAll(); for (const fn of listeners) fn(s); }, 120);
  }
  function makeClient(id) {
    const c = new BoardClient({ id, kind: BOARDS[id], host: cfg[id].host, password: cfg[id].password, transport });
    c.on('change', schedulePush);
    c.on('status', schedulePush);
    clients[id] = c;
    return c;
  }
  const startAll = () => { for (const id of Object.keys(BOARDS)) makeClient(id).startPolling(); };

  const ready = (async () => {
    await load();
    try { const b = await biometric.check(); authAvailable = !!b.available; } catch (_) { authAvailable = false; }
    startAll();
    schedulePush();
  })();

  // ── the hc API (same shape as dashboard/preload.js) ───────────────────────
  const hc = {
    platform,

    async state() { await ready; return snapshotAll(); },
    onState(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    onOta() { return () => {}; },

    async req(id, method, path, body, opts = {}) {
      await ready;
      const c = clients[id];
      if (!c) throw new Error('unknown board');
      if (!PATHS[id].test(path) || !/^(GET|POST)$/.test(method)) throw new Error('route not allowed: ' + method + ' ' + path);
      if (!c.host) return { status: 0, error: 'Board address not set' };
      const why = protectedReason(id, method, path, body);
      if (why) {
        // A command that finds the controls locked is never sent, even once the unlock succeeds:
        // face unlock is quick enough that a stray press would otherwise go straight through.
        const wasLocked = !gate.unlocked;
        const g = await gate.ensure(why + ', then repeat the command');
        if (!g.ok) return denied(g);
        if (wasLocked) return { status: 0, code: 'REATTEMPT', error: 'Controls were locked - nothing was sent. Now unlocked: repeat the command.' };
      }
      try {
        const r = await c.request(method, path, { body, priority: opts.priority, skipIfBusy: opts.skipIfBusy });
        if (r.skipped) return { status: 0, skipped: true };
        return { status: r.status, json: r.json };
      } catch (e) {
        return { status: 0, error: e.message, code: e.code };
      }
    },

    async cfgGet() {
      await ready;
      const out = {};
      for (const id of Object.keys(BOARDS)) {
        const saved = !!(cfg[id].host || cfg[id].password);
        out[id] = { host: cfg[id].host, hasPassword: !!cfg[id].password, prefill: saved ? null : FACTORY_DEFAULTS[id] };
      }
      out.encrypted = true;
      return out;
    },

    async cfgSave({ id, host, password }) {
      await ready;
      if (!BOARDS[id]) throw new Error('unknown board');
      // First-time setup (nothing saved yet) must work; changing an existing connection needs the unlock.
      if (cfg[id].host || cfg[id].password) {
        const g = await gate.ensure('change the saved connection');
        if (!g.ok) return { ok: false, error: g.message };
      }
      cfg[id].host = normalizeHost(host);
      if (typeof password === 'string' && password !== '') cfg[id].password = password;   // blank = keep
      await save();
      const old = clients[id];
      if (old) { old.stopPolling(); old.logout(); }
      makeClient(id).startPolling();
      schedulePush();
      return { ok: true };
    },

    // Try credentials without saving them. Explicit user action only: a wrong password counts
    // toward the board's shared login lockout.
    async cfgTest({ id, host, password }) {
      await ready;
      if (!BOARDS[id]) throw new Error('unknown board');
      const c = new BoardClient({ id, kind: BOARDS[id], host, password: password || cfg[id].password, transport });
      try {
        if (!c.host) return { ok: false, message: 'Enter the board address first' };
        const pub = await c.requestPublic('GET', id === 'siren' ? '/pub-status' : '/status-data', { timeout: 4000 });
        if (pub.status !== 200) return { ok: false, message: 'Board answered HTTP ' + pub.status + ' - is this the right device?' };
        if (!c.password) return { ok: true, message: 'Board reachable. Enter its password to finish.' };
        await c.login();
        const s = await c.request('GET', '/settings-data');
        await c.logout();
        return { ok: true, message: 'Connected and signed in' + (s.json && s.json.fwVersion ? ' (firmware ' + s.json.fwVersion + ')' : '') };
      } catch (e) {
        return { ok: false, message: e.code === 'AUTH' ? 'Reachable, but the password was rejected' : e.message };
      }
    },

    async reconnect(id) {
      await ready;
      const old = clients[id];
      if (!old) return false;
      old.stopPolling();
      makeClient(id).startPolling();       // a fresh client has no remembered auth failure or lockout
      schedulePush();
      return true;
    },

    // Not offered on the phone (the UI hides these buttons); answer sensibly if called anyway.
    async csv() { return { ok: false, error: 'CSV export is not available in the phone app' }; },
    async ota() { return { ok: false, error: 'Firmware updates are done from the Windows app or the board\'s own page' }; },

    async unlock() { await ready; const g = await gate.ensure('unlock the controls'); return g.ok ? { ok: true } : { ok: false, error: g.message }; },
    async lock() { gate.lock(); return true; },
    async setAuthRequired(on) {
      await ready;
      // Turning protection OFF is itself protected; turning it on is not.
      if (!on && gate.isRequired()) {
        const g = await gate.ensure('turn off the unlock protection');
        if (!g.ok) return { ok: false, error: g.message };
      }
      cfg.security.requireAuth = !!on; await save(); gate.lock(); schedulePush();
      return { ok: true };
    },
    async setAuthMethod() { return { ok: true }; },
    async info() { return { version, encrypted: true, platform }; },

    // ── lifecycle (the app calls these when it goes to / returns from the background) ──
    pause() { if (paused) return; paused = true; for (const c of Object.values(clients)) c.stopPolling(); },
    resume() { if (!paused) return; paused = false; for (const c of Object.values(clients)) c.startPolling(); },
  };
  hc.ready = ready;
  return hc;
}
