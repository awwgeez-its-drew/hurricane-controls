// Protocol tests for the phone client (src/board-client.js + src/hc.js) against the behavioural mock
// boards shared with the Windows app. Run: npm test
import './setup-paths.js';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { BoardClient, normalizeHost } from '../src/board-client.js';
import { createHc, mapBiometryError, FACTORY_DEFAULTS } from '../src/hc.js';
import { nodeTransport } from './node-transport.js';

const require = createRequire(import.meta.url);
const { createSiren, createWW } = require('../../dashboard/test/mock-boards.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(30); } return false; };
let pass = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { console.log('  FAIL ' + name + '\n       ' + (e.stack || e)); process.exitCode = 1; }
}

const siren = await createSiren({ lockMs: 1500 });
const ww = await createWW();
const mk = (kind, b, pw) => new BoardClient({ id: kind, kind, host: b.host, password: pw, transport: nodeTransport });

console.log('Siren client (phone)');
await t('logs in and receives live status by polling; reuses ONE session', async () => {
  const c = mk('siren', siren, 'Siren123!');
  c.startPolling();
  assert.ok(await until(() => c.state.conn === 'online' && c.data.status));
  assert.strictEqual(c.data.status.mode, 'idle');
  await sleep(2300);                                                  // several polls later
  assert.strictEqual(siren.auth.sessions.length, 1, 'exactly one session used across many polls');
  c.stopPolling(); await c.logout();
  assert.strictEqual(siren.auth.sessions.length, 0);
});
await t('wrong password: auth-error and NOT retried (global lockout protection)', async () => {
  const c = mk('siren', siren, 'nope');
  const before = siren.S.calls.filter((x) => x === 'POST /auth/login').length;
  c.startPolling();
  assert.ok(await until(() => c.state.conn === 'auth-error'));
  await sleep(2500);
  assert.strictEqual(siren.S.calls.filter((x) => x === 'POST /auth/login').length - before, 1, 'one login attempt only');
  c.stopPolling();
});
await t('lockout by someone else is reported and recovered from on its own', async () => {
  for (let i = 0; i < 5; i++) siren.auth.login('bad');
  const c = mk('siren', siren, 'Siren123!');
  c.startPolling();
  assert.ok(await until(() => c.state.conn === 'locked'));
  assert.ok(await until(() => c.state.conn === 'online', 6000));
  c.stopPolling(); await c.logout();
});
await t('re-logs-in transparently when the session is evicted', async () => {
  const c = mk('siren', siren, 'Siren123!');
  c.startPolling();
  assert.ok(await until(() => c.state.conn === 'online'));
  siren.auth.clear();
  const r = await c.request('GET', '/settings-data');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.fwVersion, '2.1.0');
  c.stopPolling(); await c.logout();
});
await t('/cmd: wail runs and stop ends it (JSON bodies survive the transport)', async () => {
  const c = mk('siren', siren, 'Siren123!');
  c.startPolling();
  assert.ok(await until(() => c.data.status));
  assert.deepStrictEqual((await c.request('POST', '/cmd', { body: { mode: 'wail' } })).json, { ok: true });
  assert.ok(await until(() => c.data.status.mode === 'wail'));
  await c.request('POST', '/cmd', { body: { mode: 'stop' } });
  assert.ok(await until(() => c.data.status.mode === 'idle'));
  c.stopPolling(); await c.logout();
});
await t('priority requests bypass the queue; keep-alives are skipped when busy', async () => {
  const c = mk('siren', siren, 'Siren123!');
  await c.request('GET', '/status');
  const slow = c.request('GET', '/log');
  const ka = await c.request('POST', '/cmd', { body: { mode: 'manual-ka' }, skipIfBusy: true });
  assert.strictEqual(ka.skipped, true);
  const stop = await c.request('POST', '/cmd', { body: { mode: 'stop' }, priority: true });
  assert.strictEqual(stop.status, 200);
  await slow;
  assert.strictEqual((await c.request('POST', '/cmd', { body: { mode: 'manual-ka' }, skipIfBusy: true })).status, 200);
  await c.logout();
});
await t('settings POST carries exactly what we send (numbers stay numbers)', async () => {
  const c = mk('siren', siren, 'Siren123!');
  await c.request('POST', '/settings-data', { body: { wailDuration: 90000, ntpServer: 'pool.ntp.org' } });
  assert.deepStrictEqual(siren.S.lastSettingsPost, { wailDuration: 90000, ntpServer: 'pool.ntp.org' });
  await c.logout();
});

console.log('Weather Watcher client (phone)');
await t('monitors via public /status-data WITHOUT logging in', async () => {
  const c = mk('ww', ww, '');
  c.startPolling();
  assert.ok(await until(() => c.state.conn === 'online' && c.data.status));
  assert.ok(!ww.S.calls.includes('POST /auth/login'));
  c.stopPolling();
});
await t('settings need a login, handled on demand', async () => {
  const c = mk('ww', ww, 'Weather123!');
  assert.strictEqual((await c.request('GET', '/settings-data')).json.latitude, 35.1);
  await c.request('POST', '/settings-data', { body: { ntfyTopic: 'abc', ntfyPriStop: 5 } });
  assert.deepStrictEqual(ww.S.lastSettingsPost, { ntfyTopic: 'abc', ntfyPriStop: 5 });
  await c.logout();
});
await t('reports offline then recovers', async () => {
  const tmp = await createWW({ port: 0 });
  const c = new BoardClient({ id: 'ww', kind: 'ww', host: '127.0.0.1:' + tmp.port, password: '', transport: nodeTransport });
  c.startPolling();
  assert.ok(await until(() => c.state.conn === 'online'));
  const port = tmp.port; tmp.close();
  assert.ok(await until(() => c.state.conn === 'offline', 7000));
  const again = await createWW({ port });
  assert.ok(await until(() => c.state.conn === 'online', 9000));
  c.stopPolling(); again.close();
});
await t('host normalisation and error wording', async () => {
  assert.strictEqual(normalizeHost(' http://192.168.1.50/ '), '192.168.1.50');
  assert.strictEqual(normalizeHost('hurricane.local/settings'), 'hurricane.local');
});

console.log('Bridge (window.hc)');
const memory = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), set: async (k, v) => { m.set(k, v); }, remove: async (k) => { m.delete(k); } }; };
const bio = (mode = 'allow') => { const b = { calls: 0, mode, check: async () => ({ available: true }), authenticate: async () => { b.calls++; return b.mode === 'allow' ? { ok: true } : mapBiometryError('userCancel'); } }; return b; };
const mkHc = (secure, biometric) => createHc({ transport: nodeTransport, secure, biometric, version: '9.9.9' });

await t('first run offers each board its own factory defaults and saves nothing', async () => {
  const sec = memory(); const h = mkHc(sec, bio());
  const c = await h.cfgGet();
  assert.deepStrictEqual(c.siren.prefill, FACTORY_DEFAULTS.siren);
  assert.deepStrictEqual(c.ww.prefill, { host: 'weather-watcher.local', password: 'Weather123!' });
  assert.strictEqual(sec.m.size, 0, 'nothing persisted until Save & connect');
  h.pause();
});
await t('save & connect persists, connects, and the password is never handed back to the UI', async () => {
  const sec = memory(); const h = mkHc(sec, bio());
  assert.deepStrictEqual(await h.cfgSave({ id: 'siren', host: siren.host, password: 'Siren123!' }), { ok: true });
  const c = await h.cfgGet();
  assert.deepStrictEqual([c.siren.host, c.siren.hasPassword, c.siren.prefill], [siren.host, true, null]);
  assert.ok(!JSON.stringify(c.siren).includes('Siren123!'), 'the saved password is never returned to the UI');
  assert.ok(await until(async () => (await h.state()).siren.conn === 'online'));
  assert.ok(sec.m.get('config').includes(siren.host));
  h.pause();
});
await t('the unlock gate: start needs a unlock, STOP never does, cancel fails closed', async () => {
  const sec = memory(); const b = bio('deny'); const h = mkHc(sec, b);
  await h.cfgSave({ id: 'siren', host: siren.host, password: 'Siren123!' });
  assert.ok(await until(async () => (await h.state()).siren.conn === 'online'));
  let r = await h.req('siren', 'POST', '/cmd', { mode: 'wail' });
  assert.strictEqual(r.code, 'AUTH_DENIED'); assert.strictEqual(b.calls, 1);
  assert.strictEqual(siren.S.mode, 'idle', 'refused = nothing sent');
  b.mode = 'allow';
  r = await h.req('siren', 'POST', '/cmd', { mode: 'wail' });
  assert.strictEqual(r.code, 'REATTEMPT');
  assert.strictEqual(siren.S.mode, 'idle', 'unlocking alone must not send the command');
  r = await h.req('siren', 'POST', '/cmd', { mode: 'wail' });
  assert.deepStrictEqual(r.json, { ok: true });
  const callsAfterUnlock = b.calls;
  await h.req('siren', 'POST', '/settings-data', { wailDuration: 60000 });      // inside the 5-minute window
  assert.strictEqual(b.calls, callsAfterUnlock, 'no second prompt within the window');
  h.pause(); h.resume();
  assert.strictEqual((await h.state()).auth.until, 0, 'going to the background locks');
  h.lock();
  const stop = await h.req('siren', 'POST', '/cmd', { mode: 'stop' }, { priority: true });
  assert.deepStrictEqual(stop.json, { ok: true });
  assert.strictEqual(b.calls, callsAfterUnlock, 'STOP while locked needs no unlock');
  h.pause();
});
await t('only whitelisted routes; firmware/CSV are not offered on the phone', async () => {
  const h = mkHc(memory(), bio());
  await h.cfgSave({ id: 'siren', host: siren.host, password: 'Siren123!' });
  await assert.rejects(() => h.req('siren', 'POST', '/update', {}), /route not allowed/);
  await assert.rejects(() => h.req('siren', 'GET', '/log.csv'), /route not allowed/);
  assert.strictEqual((await h.ota('siren')).ok, false);
  assert.strictEqual((await h.csv('siren')).ok, false);
  assert.strictEqual((await h.info()).platform, 'android');
  h.pause();
});
await t('pause stops polling the boards; resume restarts it', async () => {
  const h = mkHc(memory(), bio());
  await h.cfgSave({ id: 'siren', host: siren.host, password: 'Siren123!' });
  assert.ok(await until(async () => (await h.state()).siren.conn === 'online'));
  h.pause(); await sleep(300);
  const n = siren.S.calls.length; await sleep(2500);
  assert.strictEqual(siren.S.calls.length, n, 'no requests while paused');
  h.resume();
  assert.ok(await until(() => siren.S.calls.length > n, 3000), 'polling resumed');
  h.pause();
});
await t('biometric failures map to fail-closed results', async () => {
  for (const c of ['userCancel', 'systemCancel', 'authenticationFailed', 'biometryLockout', 'passcodeNotSet', 'weird']) {
    const r = mapBiometryError(c); assert.strictEqual(r.ok, false); assert.ok(r.message, c);
  }
  assert.strictEqual(mapBiometryError('passcodeNotSet').reason, 'unavailable');
  assert.strictEqual(mapBiometryError('userCancel').reason, 'cancelled');
});

siren.close(); ww.close();
console.log(`\n${pass} passed${process.exitCode ? ', SOME FAILED' : ''}`);
setTimeout(() => process.exit(process.exitCode || 0), 100);
