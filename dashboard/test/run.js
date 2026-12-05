'use strict';
const assert = require('assert');
const { createSiren, createWW } = require('./mock-boards');
const { BoardClient } = require('../lib/board-client');
const upd = require('../lib/update-check');
const { NotifyEngine } = require('../lib/notify-rules');
const sc = require('../lib/sound-config');
const fsx = require('fs');
const pathx = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(30); } return false; };

let pass = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ok   ' + name); }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + (e.stack || e)); process.exitCode = 1; }
}

(async () => {
  const siren = await createSiren({ lockMs: 1500 });
  const ww = await createWW();
  const mk = (kind, b, pw) => new BoardClient({ id: kind, kind, host: b.host, password: pw });

  console.log('Siren client');
  await t('logs in, receives live WebSocket status', async () => {
    const c = mk('siren', siren, 'Siren123!');
    c.startPolling();
    assert.ok(await until(() => c.state.conn === 'online' && c.data.status));
    assert.strictEqual(c.data.status.mode, 'idle');
    assert.strictEqual(siren.auth.sessions.length, 1, 'exactly one session used');
    c.stopPolling(); await c.logout();
    assert.strictEqual(siren.auth.sessions.length, 0, 'logout removes the session');
  });

  await t('wrong password: marks auth-error and does NOT keep retrying (global lockout protection)', async () => {
    const c = mk('siren', siren, 'nope');
    const before = siren.S.calls.filter((x) => x === 'POST /auth/login').length;
    c.startPolling();
    assert.ok(await until(() => c.state.conn === 'auth-error'));
    await sleep(1500);
    const after = siren.S.calls.filter((x) => x === 'POST /auth/login').length;
    assert.strictEqual(after - before, 1, 'one login attempt only, got ' + (after - before));
    c.stopPolling();
  });

  await t('reports lockout and recovers after it expires (resetAuth + correct password)', async () => {
    for (let i = 0; i < 5; i++) siren.auth.login('bad');           // trip the lockout the way a phone user would
    const c = mk('siren', siren, 'Siren123!');
    c.startPolling();
    assert.ok(await until(() => c.state.conn === 'locked'), 'locked state');
    assert.ok(await until(() => c.state.conn === 'online', 5000), 'recovers on its own');
    c.stopPolling(); await c.logout();
  });

  await t('re-logs-in transparently when the session is evicted', async () => {
    const c = mk('siren', siren, 'Siren123!');
    c.startPolling();
    assert.ok(await until(() => c.state.conn === 'online'));
    siren.auth.clear();                                              // e.g. password changed elsewhere
    const r = await c.request('GET', '/settings-data');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.fwVersion, '2.1.0');
    c.stopPolling(); await c.logout();
  });

  await t('/cmd: wail runs, stop ends it; log entry recorded', async () => {
    const c = mk('siren', siren, 'Siren123!');
    c.startPolling();
    assert.ok(await until(() => c.data.status));
    assert.deepStrictEqual((await c.request('POST', '/cmd', { body: { mode: 'wail' } })).json, { ok: true });
    assert.ok(await until(() => c.data.status.mode === 'wail' && c.data.status.relays[0] === 1));
    await c.request('POST', '/cmd', { body: { mode: 'stop' } });
    assert.ok(await until(() => c.data.status.mode === 'idle'));
    const log = (await c.request('GET', '/log')).json;
    assert.ok(log.entries.length >= 1);
    c.stopPolling(); await c.logout();
  });

  await t('TEST MODE blocks run modes and STOP, allows components', async () => {
    const c = mk('siren', siren, 'Siren123!');
    await c.request('POST', '/cmd', { body: { mode: 'test-lock', on: true } });
    assert.strictEqual((await c.request('POST', '/cmd', { body: { mode: 'wail' } })).json.ok, false);
    assert.strictEqual((await c.request('POST', '/cmd', { body: { mode: 'test', component: 'blower', on: true } })).json.ok, true);
    assert.strictEqual(siren.S.relays[1], 1);
    await sleep(2500);                                               // no keep-alive => board switches it off
    assert.strictEqual(siren.S.relays[1], 0, 'keep-alive failsafe');
    await c.request('POST', '/cmd', { body: { mode: 'test-lock', on: false } });
    await c.logout();
  });

  await t('priority requests bypass the queue; keep-alives are skipped when busy', async () => {
    const c = mk('siren', siren, 'Siren123!');
    await c.request('GET', '/status');
    const slow = c.request('GET', '/log');                       // occupies the queue
    const ka = await c.request('POST', '/cmd', { body: { mode: 'manual-ka' }, skipIfBusy: true });
    assert.strictEqual(ka.skipped, true, 'keep-alive skipped while busy');
    const stop = await c.request('POST', '/cmd', { body: { mode: 'stop' }, priority: true });
    assert.strictEqual(stop.status, 200);
    await slow;
    const ka2 = await c.request('POST', '/cmd', { body: { mode: 'manual-ka' }, skipIfBusy: true });
    assert.strictEqual(ka2.status, 200, 'sent when idle');
    await c.logout();
  });

  await t('settings POST only carries what we send', async () => {
    const c = mk('siren', siren, 'Siren123!');
    await c.request('POST', '/settings-data', { body: { wailDuration: 90000 } });
    assert.deepStrictEqual(siren.S.lastSettingsPost, { wailDuration: 90000 });
    assert.strictEqual((await c.request('GET', '/settings-data')).json.wailDuration, 90000);
    await c.logout();
  });

  await t('OTA upload sends multipart with the file, reports progress, refused while running', async () => {
    const c = mk('siren', siren, 'Siren123!');
    const fw = Buffer.alloc(50000, 7);
    let last = 0;
    const r = await c.uploadFirmware(fw, 'firmware.bin', (s) => { last = s; });
    assert.strictEqual(r.ok, true);
    assert.ok(last >= fw.length);
    assert.ok(siren.S.ota.bytes >= fw.length);
    assert.ok(/name="firmware"; filename="firmware.bin"/.test(siren.S.ota.head));
    siren.S.ota = null;
    await c.request('POST', '/cmd', { body: { mode: 'wail' } });
    const r2 = await c.uploadFirmware(fw, 'firmware.bin');
    assert.strictEqual(r2.ok, false);
    assert.match(r2.error, /running/);
    await c.request('POST', '/cmd', { body: { mode: 'stop' } });
    await c.logout();
  });

  console.log('Weather Watcher client');
  await t('monitors via public /status-data WITHOUT logging in', async () => {
    const c = mk('ww', ww, '');
    c.startPolling();
    assert.ok(await until(() => c.state.conn === 'online' && c.data.status));
    assert.strictEqual(c.data.status.currentAlerts[0].event, 'Tornado Warning');
    assert.ok(!ww.S.calls.includes('POST /auth/login'), 'no login needed for monitoring');
    c.stopPolling();
  });

  await t('settings need a login, handled on demand', async () => {
    const c = mk('ww', ww, 'Weather123!');
    const r = await c.request('GET', '/settings-data');
    assert.strictEqual(r.json.latitude, 35.1);
    await c.request('POST', '/settings-data', { body: { tornadoUnconfirmedMode: 'ATTACK' } });
    assert.strictEqual(ww.S.lastSettingsPost.tornadoUnconfirmedMode, 'ATTACK');
    await c.logout();
  });

  await t('reports offline then recovers', async () => {
    const tmp = await createWW({ port: 0 });
    const port = tmp.port;
    const c = new BoardClient({ id: 'ww', kind: 'ww', host: '127.0.0.1:' + port, password: '' });
    c.startPolling();
    assert.ok(await until(() => c.state.conn === 'online'));
    tmp.close();
    assert.ok(await until(() => c.state.conn === 'offline', 6000));
    const again = await createWW({ port });
    assert.ok(await until(() => c.state.conn === 'online', 8000));
    c.stopPolling(); again.close();
  });

  await t('host normalisation: scheme and path are stripped', async () => {
    const { normalizeHost } = require('../lib/board-client');
    assert.strictEqual(normalizeHost(' http://192.168.1.50/ '), '192.168.1.50');
    assert.strictEqual(normalizeHost('hurricane.local/settings'), 'hurricane.local');
    assert.strictEqual(normalizeHost('10.0.0.2:8080'), '10.0.0.2:8080');
  });

  console.log('Windows sign-in gate');
  const { AuthGate, protectedReason, UNLOCK_MS } = require('../lib/auth-gate');
  const winauth = require('../lib/winauth');
  await t('protects starting/config, never STOP or keep-alives or reads', async () => {
    const P = (id, m, p, b) => protectedReason(id, m, p, b);
    for (const mode of ['wail', 'attack', 'fastwail', 'manual', 'growl', 'btn-lock']) assert.ok(P('siren', 'POST', '/cmd', { mode }), mode);
    assert.ok(P('siren', 'POST', '/cmd', { mode: 'test-lock', on: true }));
    assert.ok(P('siren', 'POST', '/cmd', { mode: 'test', component: 'blower', on: true }));
    for (const path of ['/settings-data', '/password', '/ap-password', '/wifi-data', '/ntfy-token', '/restart']) {
      assert.ok(P('siren', 'POST', path, {}), path); assert.ok(P('ww', 'POST', path, {}), 'ww ' + path);
    }
    // must stay unlocked: a prompt can never delay stopping the siren
    assert.strictEqual(P('siren', 'POST', '/cmd', { mode: 'stop' }), null);
    assert.strictEqual(P('siren', 'POST', '/cmd', { mode: 'manual-ka' }), null);
    assert.strictEqual(P('siren', 'POST', '/cmd', { mode: 'test-ka', component: 'blower' }), null);
    assert.strictEqual(P('siren', 'POST', '/cmd', { mode: 'test', component: 'blower', on: false }), null);
    assert.strictEqual(P('siren', 'POST', '/cmd', { mode: 'test-lock', on: false }), null);
    for (const path of ['/status', '/settings-data', '/log', '/alerts', '/wifi-data']) assert.strictEqual(P('siren', 'GET', path), null, path);
    assert.strictEqual(P('ww', 'POST', '/test-link'), null);
    assert.strictEqual(P('ww', 'POST', '/ntfy-test'), null);
    // look-alike / odd bodies are not waved through as "stop"
    assert.ok(P('siren', 'POST', '/cmd', { mode: 'wail', extra: 'stop' }));
    assert.strictEqual(P('siren', 'POST', '/cmd', null), null);
  });
  await t('one sign-in unlocks for 5 minutes, then re-locks', async () => {
    let now = 1000, prompts = 0;
    const g = new AuthGate({ required: () => true, now: () => now, verify: async () => { prompts++; return { ok: true }; } });
    assert.strictEqual(g.unlocked, false);
    assert.deepStrictEqual(await g.ensure('x'), { ok: true });
    now += UNLOCK_MS - 1; assert.deepStrictEqual(await g.ensure('x'), { ok: true }); assert.strictEqual(prompts, 1);
    now += 2; assert.strictEqual(g.unlocked, false);
    await g.ensure('x'); assert.strictEqual(prompts, 2);
    g.lock(); assert.strictEqual(g.unlocked, false);
  });
  await t('simultaneous protected requests share a single prompt', async () => {
    let prompts = 0;
    const g = new AuthGate({ required: () => true, verify: async () => { prompts++; await sleep(60); return { ok: true }; } });
    const rs = await Promise.all([g.ensure('a'), g.ensure('b'), g.ensure('c')]);
    assert.ok(rs.every((r) => r.ok)); assert.strictEqual(prompts, 1);
  });
  await t('cancel / deny / a throwing prompt all fail CLOSED and do not unlock', async () => {
    for (const v of [async () => ({ ok: false, reason: 'cancelled' }), async () => ({ ok: false }), async () => { throw new Error('boom'); }, async () => undefined]) {
      const g = new AuthGate({ required: () => true, verify: v });
      const r = await g.ensure('x'); assert.strictEqual(r.ok, false); assert.ok(r.message); assert.strictEqual(g.unlocked, false);
    }
  });
  await t('not required => never prompts', async () => {
    const g = new AuthGate({ required: () => false, verify: async () => { throw new Error('should not be called'); } });
    assert.deepStrictEqual(await g.ensure('x'), { ok: true });
  });
  await t('PowerShell helper: strings are quoted (no injection) and results map correctly', async () => {
    const sc = winauth.buildScript(4242, "Cap'tion", "evil'; Remove-Item C:\\x #");
    assert.ok(sc.includes("'Cap''tion'") && sc.includes("'evil''; Remove-Item C:\\x #'"));
    assert.ok(sc.includes('[long]4242'));
    assert.ok(/\r\n'@\r\n/.test(sc), 'here-string terminator on its own line');
    assert.strictEqual(winauth.buildScript('1; calc', 'a', 'b').includes('calc'), false, 'hwnd is numeric-only');
    assert.deepStrictEqual(winauth.interpret('OK\r\n'), { ok: true });
    assert.strictEqual(winauth.interpret('CANCEL').reason, 'cancelled');
    assert.strictEqual(winauth.interpret('FAIL').reason, 'denied');
    assert.strictEqual(winauth.interpret('UNSUPPORTED').reason, 'unsupported');
    assert.strictEqual(winauth.interpret('ERR:Add-Type blocked').reason, 'unavailable');
    assert.strictEqual(winauth.interpret('').ok, false);
    assert.strictEqual((await winauth.verify({ hwnd: 0, caption: 'c', message: 'm' })).reason, process.platform === 'win32' ? (await winauth.verify({ hwnd: 0, caption: 'c', message: 'm', timeoutMs: 1 })).reason : 'unavailable');
  });

  await t('Windows Hello flow: used first, final on cancel/fail, falls back to password only when unusable', async () => {
    const mk = (helloOut, pwOut) => { const calls = []; return { calls, run: async (script) => { const hello = script.includes('UserConsentVerifier'); calls.push(hello ? 'hello' : 'password'); const v = hello ? helloOut : pwOut; if (v instanceof Error) throw v; return v; } }; };
    const base = { hwnd: 1, caption: 'c', message: 'm' };
    let m = mk('HELLO:Verified\r\n', 'OK');
    assert.deepStrictEqual(await winauth.verify(base, m.run), { ok: true }); assert.deepStrictEqual(m.calls, ['hello']);
    m = mk('HELLO:Canceled', 'OK');
    let r = await winauth.verify(base, m.run); assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, 'cancelled'); assert.deepStrictEqual(m.calls, ['hello'], 'cancel must NOT fall through to the password box');
    m = mk('HELLO:RetriesExhausted', 'OK');
    r = await winauth.verify(base, m.run); assert.strictEqual(r.ok, false); assert.deepStrictEqual(m.calls, ['hello']);
    for (const out of ['HELLO:NA:NotConfiguredForUser', 'HELLO:NA:DeviceNotPresent', 'HELLO:NotConfiguredForUser', 'HELLO:ERR:projection failed', '', new Error('spawn failed')]) {
      m = mk(out, 'OK'); r = await winauth.verify(base, m.run);
      assert.deepStrictEqual(r, { ok: true }, 'fallback for ' + out); assert.deepStrictEqual(m.calls, ['hello', 'password']);
    }
    m = mk('HELLO:Verified', 'OK'); r = await winauth.verify({ ...base, method: 'password' }, m.run);
    assert.deepStrictEqual(m.calls, ['password'], 'password-only never opens Hello');
    m = mk('HELLO:NA:x', 'CANCEL'); r = await winauth.verify(base, m.run); assert.strictEqual(r.reason, 'cancelled');
    m = mk('HELLO:NA:x', new Error('blocked')); r = await winauth.verify(base, m.run); assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, 'unavailable');
    const hs = winauth.buildHelloScript("it's \"quoted\" $x"); assert.ok(hs.includes("'it''s \"quoted\" $x'"));
  });

  console.log('Update check');
  await t('picks the newest published dashboard release and ignores everything else', () => {
    const l = upd.pickLatest([
      { tag_name: 'v2.1.0', html_url: 'x' }, { tag_name: 'android-v9.0.0' },
      { tag_name: 'dashboard-v1.2.0', html_url: 'https://github.com/awwgeez-its-drew/hurricane-controls/releases/tag/dashboard-v1.2.0' },
      { tag_name: 'dashboard-v1.10.0', html_url: 'https://github.com/awwgeez-its-drew/hurricane-controls/releases/tag/dashboard-v1.10.0' },
      { tag_name: 'dashboard-v9.0.0', draft: true }, { tag_name: 'dashboard-v9.1.0', prerelease: true }, { tag_name: 'dashboard-vbad' }]);
    assert.strictEqual(l.version, '1.10.0');
    assert.strictEqual(upd.pickLatest([]), null); assert.strictEqual(upd.pickLatest(null), null);
  });
  await t('reports available / up to date / errors, and only links to this repository', async () => {
    const rel = (tag, url) => async () => ({ ok: true, json: async () => [{ tag_name: tag, html_url: url }] });
    const good = 'https://github.com/awwgeez-its-drew/hurricane-controls/releases/tag/dashboard-v1.1.0';
    let r = await upd.checkForUpdate('1.0.0', rel('dashboard-v1.1.0', good));
    assert.deepStrictEqual([r.ok, r.available, r.latest, r.url], [true, true, '1.1.0', good]);
    r = await upd.checkForUpdate('1.1.0', rel('dashboard-v1.1.0', good)); assert.strictEqual(r.available, false);
    r = await upd.checkForUpdate('1.2.0', rel('dashboard-v1.1.0', good)); assert.strictEqual(r.available, false, 'never offers a downgrade');
    r = await upd.checkForUpdate('1.0.0', rel('dashboard-v1.1.0', 'https://evil.example/x')); assert.ok(r.url.startsWith(upd.PAGE_PREFIX));
    r = await upd.checkForUpdate('1.0.0', async () => ({ ok: false, status: 403 })); assert.strictEqual(r.ok, false); assert.ok(/limiting/.test(r.error));
    r = await upd.checkForUpdate('1.0.0', async () => { throw new Error('offline'); }); assert.strictEqual(r.ok, false); assert.ok(/offline/.test(r.error));
  });

  console.log('Notification rules');
  const sn = (o = {}) => ({ conn: 'online', fails: 0, data: { status: { mode: 'idle', btnLocked: false, testMode: false, ...o } } });
  const wn = (o = {}) => ({ conn: 'online', fails: 0, data: { status: { apiGreen: true, currentAlerts: [], ...o } } });
  const titles = (ev) => ev.map((e) => e.cat + ':' + e.title);
  await t('siren: first reading is silent; start and stop are announced', () => {
    const e = new NotifyEngine();
    assert.deepStrictEqual(e.update({ siren: sn({ mode: 'wail' }) }, 0), [], 'baseline while already running');
    assert.deepStrictEqual(titles(e.update({ siren: sn({ mode: 'idle' }) }, 1)), ['siren:Siren stopped']);
    assert.deepStrictEqual(titles(e.update({ siren: sn({ mode: 'fastwail' }) }, 2)), ['siren:Siren started: Fast Wail']);
    assert.deepStrictEqual(e.update({ siren: sn({ mode: 'fastwail' }) }, 3), [], 'no repeat');
  });
  await t('alerts: new ones announced (Tornado Emergency by name), ended ones too, existing ones silent', () => {
    const e = new NotifyEngine();
    const a1 = { id: 'a1', event: 'Tornado Warning', tag: 'CATASTROPHIC', headline: 'Take cover' }, a2 = { id: 'a2', event: 'Severe Thunderstorm Watch', headline: 'Watch' };
    assert.deepStrictEqual(e.update({ ww: wn({ currentAlerts: [a2] }) }, 0), []);
    assert.deepStrictEqual(titles(e.update({ ww: wn({ currentAlerts: [a2, a1] }) }, 1)), ['alerts:New alert: Tornado Emergency']);
    assert.deepStrictEqual(titles(e.update({ ww: wn({ currentAlerts: [a1] }) }, 2)), ['alerts:Alert ended: Severe Thunderstorm Watch']);
  });
  await t('alerts: a PDS alert is announced with PDS in front of its name (the damage-tag name is unchanged)', () => {
    const e = new NotifyEngine();
    e.update({ ww: wn({ currentAlerts: [] }) }, 0);
    const pdsWatch = { id: 'w1', event: 'Tornado Watch', pds: true, headline: 'Watch 222' };
    const pdsEmergency = { id: 'w2', event: 'Tornado Warning', tag: 'CATASTROPHIC', pds: true, headline: 'x' };
    assert.deepStrictEqual(titles(e.update({ ww: wn({ currentAlerts: [pdsWatch, pdsEmergency] }) }, 1)),
      ['alerts:New alert: PDS Tornado Watch', 'alerts:New alert: PDS Tornado Emergency']);
    assert.deepStrictEqual(titles(e.update({ ww: wn({ currentAlerts: [] }) }, 2)),
      ['alerts:Alert ended: PDS Tornado Watch', 'alerts:Alert ended: PDS Tornado Emergency']);
  });
  await t('boards: offline only after 3 failed polls, once; back online once; re-baselines after', () => {
    const e = new NotifyEngine();
    e.update({ siren: sn({ mode: 'wail' }) }, 0);
    const off = (n) => ({ siren: { conn: 'offline', fails: n, error: 'Timed out', data: {} } });
    assert.deepStrictEqual(e.update(off(1), 1), []); assert.deepStrictEqual(e.update(off(2), 2), []);
    assert.deepStrictEqual(titles(e.update(off(3), 3)), ['boards:Siren Controller is offline']);
    assert.deepStrictEqual(e.update(off(9), 4), [], 'only once');
    assert.deepStrictEqual(titles(e.update({ siren: sn({ mode: 'idle' }) }, 5)), ['boards:Siren Controller is back online'], 'no stop announcement: it re-baselines');
  });
  await t('boards: a rejected password is announced once', () => {
    const e = new NotifyEngine(); const s = { siren: { conn: 'auth-error', fails: 1, data: {} } };
    assert.deepStrictEqual(titles(e.update(s, 0)), ['boards:Siren Controller rejected the saved password']); assert.deepStrictEqual(e.update(s, 1), []);
  });
  await t('problems: NWS trouble after 60 s and its recovery; TEST MODE left on; panel locked', () => {
    const e = new NotifyEngine();
    e.update({ ww: wn(), siren: sn() }, 0);
    assert.deepStrictEqual(e.update({ ww: wn({ apiGreen: false, apiDetail: 'HTTP 500' }) }, 1000), []);
    assert.deepStrictEqual(titles(e.update({ ww: wn({ apiGreen: false, apiDetail: 'HTTP 500' }) }, 62000)), ['problems:Weather Watcher cannot get NWS data']);
    assert.deepStrictEqual(titles(e.update({ ww: wn() }, 63000)), ['problems:Weather Watcher is getting NWS data again']);
    assert.deepStrictEqual(titles(e.update({ siren: sn({ btnLocked: true }) }, 64000)), ['problems:Siren panel controls locked']);
    e.update({ siren: sn({ testMode: true }) }, 65000);
    assert.deepStrictEqual(e.update({ siren: sn({ testMode: true }) }, 65000 + 9 * 60000), []);
    assert.deepStrictEqual(titles(e.update({ siren: sn({ testMode: true }) }, 65000 + 10 * 60000)), ['problems:TEST MODE is still on']);
    assert.deepStrictEqual(e.update({ siren: sn({ testMode: true }) }, 65000 + 11 * 60000), [], 'once per episode');
  });

  await t('sounds: defaults, validation of untrusted settings, and what each choice resolves to', () => {
    const d = sc.defaults();
    assert.deepStrictEqual([d.siren.id, d.alerts.id, d.boards.id, d.problems.id], ['siren', 'alert', 'link', 'caution']);
    assert.deepStrictEqual(sc.sanitize(undefined), d, 'no sound settings (older config): defaults');
    assert.deepStrictEqual(sc.sanitize({ volume: 7, alerts: { id: 'nope' }, boards: 'x' }).alerts, d.alerts, 'unknown id ignored');
    assert.strictEqual(sc.sanitize({ volume: 7 }).volume, 1); assert.strictEqual(sc.sanitize({ volume: -2 }).volume, 0);
    assert.strictEqual(sc.sanitize({ volume: 'loud' }).volume, 0.8);
    for (const bad of ['../x.wav', 'a/b.wav', 'a\\b.wav', 'x.exe', '..', '', null, 5]) assert.strictEqual(sc.sanitize({ siren: { id: 'custom', file: bad } }).siren.id, 'siren', 'rejects custom file ' + bad);
    assert.deepStrictEqual(sc.sanitize({ siren: { id: 'custom', file: 'custom-siren.mp3', name: 'x.mp3' } }).siren, { id: 'custom', file: 'custom-siren.mp3', name: 'x.mp3' });
    assert.deepStrictEqual(sc.resolve(d, 'alerts'), { kind: 'file', custom: false, file: 'alert.wav', id: 'alert', volume: 0.8 });
    assert.strictEqual(sc.resolve(sc.sanitize({ boards: { id: 'off' } }), 'boards').kind, 'silent');
    assert.strictEqual(sc.resolve(sc.sanitize({ boards: { id: 'system' } }), 'boards').kind, 'system');
    assert.strictEqual(sc.resolve(sc.sanitize({ alerts: { id: 'chime' } }), 'test').file, 'chime.wav', 'uncategorised notices use the alerts sound');
  });
  await t('sounds: every bundled sound has a WAV file that is a valid, un-clipped, short mono clip', () => {
    for (const b of sc.BUNDLED) {
      const f = fsx.readFileSync(pathx.join(__dirname, '..', 'sounds', b.file));
      assert.strictEqual(f.toString('ascii', 0, 4), 'RIFF'); assert.strictEqual(f.toString('ascii', 8, 12), 'WAVE');
      assert.strictEqual(f.readUInt16LE(22), 1, b.file + ' mono'); assert.strictEqual(f.readUInt16LE(34), 16, b.file + ' 16-bit');
      const rate = f.readUInt32LE(24), n = (f.length - 44) / 2, secs = n / rate;
      assert.ok(secs > 0.2 && secs < 3, b.file + ' length ' + secs);
      let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(f.readInt16LE(44 + i * 2)));
      assert.ok(peak > 8000 && peak < 32000, b.file + ' peak ' + peak);
    }
  });
  await t('installer art: the branded NSIS images exist at the sizes the installer expects', () => {
    const dim = (n) => { const f = fsx.readFileSync(pathx.join(__dirname, '..', 'build', n)); assert.strictEqual(f.toString('ascii', 0, 2), 'BM', n); return [f.readInt32LE(18), Math.abs(f.readInt32LE(22)), f.readUInt16LE(28)]; };
    assert.deepStrictEqual(dim('installerSidebar.bmp'), [164, 314, 24]); assert.deepStrictEqual(dim('uninstallerSidebar.bmp'), [164, 314, 24]);
    assert.deepStrictEqual(dim('installerHeader.bmp'), [150, 57, 24]);
    const nsis = require('../package.json').build.nsis;
    for (const k of ['installerSidebar', 'uninstallerSidebar', 'installerHeader', 'installerIcon', 'uninstallerIcon', 'license']) assert.ok(fsx.existsSync(pathx.join(__dirname, '..', nsis[k])), k + ' file exists');
    assert.ok(/MIT License/.test(fsx.readFileSync(pathx.join(__dirname, '..', nsis.license), 'utf8')));
  });

  siren.close(); ww.close();
  console.log(`\n${pass} passed${process.exitCode ? ', SOME FAILED' : ''}`);
  setTimeout(() => process.exit(process.exitCode || 0), 100);
})();
