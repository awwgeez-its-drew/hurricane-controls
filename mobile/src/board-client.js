// Talks to one Hurricane Controls board (siren controller or Weather Watcher) over its
// existing HTTP API. This is the phone-side twin of dashboard/lib/board-client.js and keeps
// the same rules, which exist because of how the firmware behaves:
//  * Login failures count against a *global* 5-strike / 30 s lockout on the board (it also
//    locks out anyone on the web UI). A wrong password is therefore never retried
//    automatically: the board goes to "auth-error" until the user fixes it.
//  * The board keeps only 4 sessions and evicts the oldest, so log in once, reuse the cookie,
//    and log in again only on a 401.
//  * ESP32 sockets are scarce: one request at a time per board, except STOP (priority).
// Differences from the desktop client: no WebSocket (the siren is polled over HTTP once a
// second) and the network goes through an injected `transport` (Capacitor's native HTTP on
// Android, which has no CORS and lets us set the Cookie header ourselves).

const REQ_TIMEOUT_MS = 5000;
const SIREN_POLL_MS = 1000;
const ALERTS_POLL_MS = 5000;

export function normalizeHost(h) {
  return String(h || '').trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '');
}

function friendly(e) {
  const m = String((e && (e.message || e.errorMessage)) || e || '');
  if (/time(d)? ?out/i.test(m)) return 'Timed out';
  if (/resolve|unknownhost|enotfound|not known|no address/i.test(m)) return 'Address not found';
  if (/refused|econnrefused/i.test(m)) return 'Connection refused';
  if (/unreachable|enetunreach|ehostunreach|no route/i.test(m)) return 'Host unreachable';
  if (/reset|econnreset|broken pipe|eof/i.test(m)) return 'Connection reset';
  return m || 'Unreachable';
}
const backoff = (n) => Math.min(15000, 1500 * Math.max(1, n));

function header(h, name) {
  if (!h) return undefined;
  const k = Object.keys(h).find((x) => x.toLowerCase() === name);
  return k === undefined ? undefined : h[k];
}

export class BoardClient {
  /** @param {{id:string, kind:'siren'|'ww', host:string, password:string, transport:{request:Function}}} cfg */
  constructor(cfg) {
    this.id = cfg.id;
    this.kind = cfg.kind;
    this.host = normalizeHost(cfg.host);
    this.password = cfg.password || '';
    this.transport = cfg.transport;
    this.cookie = '';
    this.state = { conn: this.host ? 'connecting' : 'unconfigured', error: '', lastOk: 0 };
    this.data = {};
    this._queue = Promise.resolve();
    this._pending = 0;
    this._timers = new Set();
    this._stopped = true;
    this._lockedUntil = 0;
    this._authFailed = false;
    this._failCount = 0;
    this._listeners = { change: [], status: [] };
  }

  on(evt, fn) { this._listeners[evt].push(fn); }
  _emit(evt) { for (const fn of this._listeners[evt]) fn(); }

  _setConn(conn, error = '') {
    const changed = this.state.conn !== conn || this.state.error !== error;
    this.state.conn = conn; this.state.error = error;
    if (conn === 'online') this.state.lastOk = Date.now();
    if (changed) this._emit('change');
  }

  snapshot() { return { id: this.id, kind: this.kind, host: this.host, ...this.state, data: this.data }; }

  // ── low-level HTTP ───────────────────────────────────────────────────────
  async _raw(method, path, { body, headers = {}, timeout = REQ_TIMEOUT_MS } = {}) {
    const h = { Connection: 'close', ...headers };
    if (this.cookie) h.Cookie = this.cookie;
    if (body !== undefined && body !== null && !h['Content-Type']) h['Content-Type'] = 'application/json';
    const res = await this.transport.request({ method, url: `http://${this.host}${path}`, headers: h, body, timeout });
    const sc = header(res.headers, 'set-cookie');
    if (sc) {
      const m = /(?:^|[\s,;])sid=([^;,\s]*)/.exec(String(sc));
      if (m) this.cookie = m[1] ? 'sid=' + m[1] : '';
    }
    return { status: res.status, headers: res.headers || {}, text: res.text == null ? '' : String(res.text) };
  }

  // ── auth ─────────────────────────────────────────────────────────────────
  async login() {
    if (Date.now() < this._lockedUntil) {
      const s = Math.ceil((this._lockedUntil - Date.now()) / 1000);
      const err = new Error(`Board is locked out after failed logins - retry in ${s}s`);
      err.code = 'LOCKED'; throw err;
    }
    if (this._authFailed) {
      const err = new Error('Wrong password - update it in Connections');
      err.code = 'AUTH'; throw err;
    }
    this.cookie = '';
    const res = await this._raw('POST', '/auth/login', { body: { password: this.password } });
    let j = {};
    try { j = JSON.parse(res.text); } catch (_) { /* fallthrough */ }
    if (j.ok && this.cookie) { this._authFailed = false; return true; }
    if (j.locked) {
      this._lockedUntil = Date.now() + (j.retryAfter || 30) * 1000 + 500;
      const err = new Error(`Board is locked out after failed logins - retry in ${j.retryAfter || 30}s`);
      err.code = 'LOCKED'; throw err;
    }
    this._authFailed = true;                         // plain wrong password: do NOT retry automatically
    const err = new Error('Wrong password - update it in Connections');
    err.code = 'AUTH'; throw err;
  }

  /** Serialised, authenticated request. Returns {status, json, text}. */
  request(method, path, opts = {}) {
    const run = async () => {
      let res = await this._raw(method, path, opts);
      if (res.status === 401 || (res.status === 302 && /\/login/.test(header(res.headers, 'location') || ''))) {
        await this.login();
        res = await this._raw(method, path, opts);
        if (res.status === 401) { const err = new Error('Not authorised'); err.code = 'AUTH'; throw err; }
      }
      let json;
      const ct = String(header(res.headers, 'content-type') || '');
      if (ct.includes('json') || /^\s*[{[]/.test(res.text)) { try { json = JSON.parse(res.text); } catch (_) { /* ignore */ } }
      return { status: res.status, headers: res.headers, json, text: res.text };
    };
    // STOP (priority) must never wait behind a slow settings load.
    if (opts.priority) return run();
    // Keep-alives are worthless late: skip rather than queue a burst for when the board recovers.
    if (opts.skipIfBusy && this._pending > 0) return Promise.resolve({ status: 0, skipped: true });
    this._pending++;
    const p = this._queue.then(run, run);
    this._queue = p.catch(() => {});
    const done = () => { this._pending--; };
    p.then(done, done);
    return p;
  }

  /** Request that must work before we have credentials (public routes). */
  async requestPublic(method, path, opts = {}) {
    const p = this._queue.then(() => this._raw(method, path, opts));
    this._queue = p.catch(() => {});
    const res = await p;
    let json;
    try { json = JSON.parse(res.text); } catch (_) { /* ignore */ }
    return { status: res.status, json, text: res.text };
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  _after(ms, fn) {
    const t = setTimeout(() => { this._timers.delete(t); if (!this._stopped) fn(); }, ms);
    this._timers.add(t);
    return t;
  }

  startPolling() {
    if (!this._stopped) return;
    this._stopped = false;
    if (!this.host) { this._setConn('unconfigured'); return; }
    if (this.kind === 'siren') this._sirenLoop(); else this._wwLoop();
    this._alertsLoop();
  }

  stopPolling() {
    this._stopped = true;
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
  }

  /** Forget a previous bad-password / lockout verdict (the user pressed Connect). */
  resetAuth() { this._authFailed = false; this._lockedUntil = 0; this.cookie = ''; }

  _handleError(e) {
    this._failCount++;
    if (e.code === 'AUTH') { this._setConn('auth-error', e.message); return 'auth'; }
    if (e.code === 'LOCKED') { this._setConn('locked', e.message); return 'locked'; }
    this._setConn('offline', friendly(e));
    return 'net';
  }

  // Siren: login once, then poll /status every second.
  async _sirenLoop() {
    if (this._stopped) return;
    try {
      const r = await this.request('GET', '/status', { timeout: 4000 });
      if (r.status === 200 && r.json) {
        this.data.status = r.json; this._failCount = 0; this._setConn('online'); this._emit('status');
      } else {
        throw new Error('HTTP ' + r.status);
      }
      this._after(SIREN_POLL_MS, () => this._sirenLoop());
    } catch (e) {
      const kind = this._handleError(e);
      if (kind === 'auth') return;                                  // wait for the user to fix the password
      const wait = kind === 'locked' ? Math.max(1000, this._lockedUntil - Date.now()) : backoff(this._failCount);
      this._after(wait, () => this._sirenLoop());
    }
  }

  // Weather Watcher: /status-data is public, so monitoring never needs the password.
  async _wwLoop() {
    if (this._stopped) return;
    try {
      const r = await this.requestPublic('GET', '/status-data', { timeout: 4000 });
      if (r.status === 200 && r.json) {
        this.data.status = r.json; this._failCount = 0; this._setConn('online'); this._emit('status');
      } else {
        throw new Error('HTTP ' + r.status);
      }
      this._after(SIREN_POLL_MS, () => this._wwLoop());
    } catch (e) {
      this._handleError(e);
      this._after(backoff(this._failCount), () => this._wwLoop());
    }
  }

  // Siren /alerts (what the Weather Watcher has told the siren): slow poll.
  async _alertsLoop() {
    if (this._stopped || this.kind !== 'siren') return;
    if (this.state.conn === 'online') {
      try {
        const r = await this.request('GET', '/alerts');
        if (r.json) { this.data.alerts = r.json; this._emit('status'); }
      } catch (_) { /* surfaced by the main loop */ }
    }
    this._after(ALERTS_POLL_MS, () => this._alertsLoop());
  }

  async logout() {
    if (!this.cookie) return;
    try { await this._raw('POST', '/auth/logout', { timeout: 1500 }); } catch (_) { /* best effort */ }
    this.cookie = '';
  }
}
