// The phone UI end to end: the real built www/ (shared dashboard UI + phone layout + bridge) in a
// phone-sized Electron window with the native pieces replaced by test stand-ins.
// Run:  npm run web && xvfb-run -a node test/ui-mobile.js     (npm run test:ui does both)
import './setup-paths.js';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const { createSiren, createWW } = require('../../dashboard/test/mock-boards.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const www = path.join(here, '..', 'www');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shotDir = process.env.SHOTS || '';

async function launch(env) {
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(here, 'harness-main.cjs'), '--no-sandbox', '--user-data-dir=' + fs.mkdtempSync(path.join(os.tmpdir(), 'hc-m-'))],
    env: { ...process.env, HC_WWW: www, ...env },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  // page.waitForFunction string-evals, which the app's CSP rightly blocks: poll with evaluate().
  const until = async (fn, ms = 6000) => { const end = Date.now() + ms; for (;;) { if (await page.evaluate(fn)) return; if (Date.now() > end) throw new Error('timeout: ' + String(fn).slice(0, 110)); await sleep(60); } };
  const hold = async (sel, ms) => { const b = await page.locator(sel).first().boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await sleep(ms); await page.mouse.up(); };
  const shot = async (n) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, 'mobile-' + n + '.png') }); };
  const t = async (name, fn) => { try { await fn(); console.log('  ok   ' + name); } catch (e) { fails++; console.log('  FAIL ' + name + '\n       ' + (e.message || e)); } };
  const nav = (p) => page.click('#nav button[data-page=' + p + ']');
  const bio = () => page.evaluate(() => window.__HC_TEST__.state.bioCalls);
  const calls = () => page.evaluate(() => window.__HC_TEST__.state.ntfyCalls);
  return { app, page, errors, until, hold, shot, t, nav, bio, calls };
}
let fails = 0;
const b64 = (s) => s;

(async () => {
  const siren = await createSiren(), ww = await createWW();
  const cfg = JSON.stringify({ siren: { host: siren.host, password: 'Siren123!' }, ww: { host: ww.host, password: 'Weather123!' }, security: { requireAuth: true } });

  console.log('configured phone');
  const m = await launch({ HC_TEST_CONFIG: cfg });
  const { page, until, hold, t, nav } = m;
  await until(() => document.querySelector('#topSiren').textContent.includes('online') && document.querySelector('#topWw').textContent.includes('online'));

  await t('phone layout: tab bar sits directly above a full-width STOP bar, four short tabs, no sideways scroll', async () => {
    const r = await page.evaluate(() => {
      const q = (s) => document.querySelector(s).getBoundingClientRect();
      const side = q('#side'), stop = q('#gStop');
      return { mobile: document.documentElement.classList.contains('mobile'), sideBottom: side.bottom, stopTop: stop.top, stopBottom: stop.bottom, stopW: stop.width, winW: window.innerWidth, winH: window.innerHeight,
        tabs: [...document.querySelectorAll('#nav button')].map((b) => b.textContent.trim()), sideW: side.width,
        hidden: [...document.querySelectorAll('.desktop-only')].every((e) => getComputedStyle(e).display === 'none'), brand: getComputedStyle(document.querySelector('.brand')).display };
    });
    assert.ok(r.mobile);
    assert.ok(Math.abs(r.sideBottom - r.stopTop) < 1.5, 'tabs directly above STOP');
    assert.ok(Math.abs(r.stopBottom - r.winH) < 1.5, 'STOP pinned to the bottom');
    assert.ok(Math.abs(r.stopW - r.winW) < 1.5 && Math.abs(r.sideW - r.winW) < 1.5, 'full width: ' + JSON.stringify(r));
    assert.deepStrictEqual(r.tabs, ['Overview', 'Siren', 'Weather', 'Setup']);
    assert.ok(r.hidden, 'desktop-only controls hidden');
    assert.strictEqual(r.brand, 'none');
    for (const pg of ['overview', 'siren', 'ww', 'system']) {
      await nav(pg); await sleep(150);
      const o = await page.evaluate(() => { const p = document.querySelector('#pages'); return { sw: p.scrollWidth, cw: p.clientWidth, doc: document.documentElement.scrollWidth, win: window.innerWidth }; });
      assert.ok(o.sw <= o.cw + 1 && o.doc <= o.win + 1, pg + ' overflows sideways: ' + JSON.stringify(o));
      const top = await page.evaluate(() => { const t = document.querySelector('#top'); return { sw: t.scrollWidth, cw: t.clientWidth, chips: [...t.querySelectorAll('.chip')].filter((c) => c.getBoundingClientRect().right > window.innerWidth + 1).map((c) => c.textContent) }; });
      assert.ok(top.sw <= top.cw + 1 && top.chips.length === 0, pg + ' top bar spills over: ' + JSON.stringify(top));
    }
    await nav('overview');
  });

  await t('no visible scroll bars anywhere (they would take layout width), while content still scrolls', async () => {
    for (const pg of ['overview', 'siren', 'ww', 'system']) {
      await nav(pg); await sleep(150);
      const r = await page.evaluate(() => {
        const out = [];
        for (const el of document.querySelectorAll('html, body, #pages, .scroll, .tabs, .page.on, table')) {
          const cs = getComputedStyle(el);
          const bw = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth), bh = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
          const sbW = el.offsetWidth - el.clientWidth - bw, sbH = el.offsetHeight - el.clientHeight - bh;
          const pseudo = getComputedStyle(el, '::-webkit-scrollbar');
          if (el.offsetWidth && (sbW > 0.5 || sbH > 0.5 || (pseudo.display !== 'none' && el.scrollHeight > el.clientHeight + 1))) out.push(el.tagName + '#' + el.id + '.' + el.className + ' sb=' + sbW + 'x' + sbH + ' pseudo=' + pseudo.display);
        }
        const p = document.querySelector('#pages');
        return { out, scrolls: p.scrollHeight > p.clientHeight, scrollbarWidthCss: getComputedStyle(p).scrollbarWidth };
      });
      assert.deepStrictEqual(r.out, [], pg + ' has visible scroll bars: ' + r.out.join('; '));
      assert.strictEqual(r.scrollbarWidthCss, 'none');
    }
    // it is still scrollable by touch/wheel: the overview is taller than the screen
    await nav('overview');
    const moved = await page.evaluate(async () => { const p = document.querySelector('#pages'); p.scrollTop = 0; p.scrollTop = 300; await new Promise((r) => setTimeout(r, 100)); return p.scrollTop; });
    assert.ok(moved > 100, 'content still scrolls: ' + moved);
    await page.evaluate(() => { document.querySelector('#pages').scrollTop = 0; });
  });

  await t('overview on a phone: warnings banner, three solid mode buttons with waveforms, hero art', async () => {
    const r = await page.evaluate(() => ({
      banner: !!document.querySelector('.page.on .warnbanner .wrow'),
      btns: [...document.querySelectorAll('.page.on .modes.big .hold')].map((b) => { const q = b.getBoundingClientRect(); return { w: q.width, h: q.height, wf: !!b.querySelector('svg.wf') }; }),
      art: document.querySelector('.page.on .siren-art').getBoundingClientRect().width,
    }));
    assert.ok(r.banner);
    assert.strictEqual(r.btns.length, 3);
    for (const b of r.btns) { assert.ok(b.w >= 90 && b.h >= 90 && b.wf, JSON.stringify(b)); }
    assert.ok(r.art >= 100 && r.art <= 130);
    await m.shot('overview');
  });

  await t('holding WAIL while locked only unlocks; holding again starts the siren', async () => {
    assert.strictEqual(await m.bio(), 0);
    siren.S.cmds = [];
    await hold('.page.on .modes.big .hold.wail', 1300);
    await until(() => document.querySelector('#authChip').textContent.includes('Unlocked'));
    await sleep(600);
    assert.deepStrictEqual(siren.S.cmds, [], 'the command pressed while locked is not sent');
    assert.strictEqual(siren.S.mode, 'idle');
    await hold('.page.on .modes.big .hold.wail', 1300);
    await until(() => document.querySelector('.page.on .hero .mode').textContent === 'Wail');
    assert.strictEqual(siren.S.mode, 'wail');
    assert.strictEqual(await m.bio(), 1, 'exactly one unlock prompt');
    assert.ok(await page.evaluate(() => document.querySelector('.page.on .hero').dataset.sound === 'on'), 'waves while sounding');
    await m.shot('running');
  });
  await t('STOP works while LOCKED with no prompt', async () => {
    await page.click('#authChip');                                                     // lock now
    await until(() => document.querySelector('#authChip').textContent.includes('Locked'));
    await hold('#gStop', 700);
    await until(() => document.querySelector('.page.on .hero .mode').textContent === 'Idle');
    assert.strictEqual(siren.S.mode, 'idle');
    assert.strictEqual(await m.bio(), 1, 'no prompt for STOP');
  });
  await t('a cancelled unlock fails closed: nothing is sent', async () => {
    await page.evaluate(() => { window.__HC_TEST__.state.bioMode = 'deny'; });
    siren.S.cmds = [];
    await hold('.page.on .modes.big .hold.fastwail', 1300); await sleep(600);
    assert.strictEqual(siren.S.mode, 'idle');
    assert.deepStrictEqual(siren.S.cmds, []);
    assert.ok(await page.locator('.toast:has-text("cancelled")').count());
    await page.evaluate(() => { window.__HC_TEST__.state.bioMode = 'allow'; });
  });

  await t('Siren page: MANUAL needs an unlock first, then sounds only while held', async () => {
    await nav('siren');
    await page.evaluate(() => { document.querySelector('#authChip').click(); });       // unlock (prompt)
    await until(() => document.querySelector('#authChip').textContent.includes('Unlocked'));
    const b = await page.locator('.page.on .hold.manual').boundingBox();
    await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down();
    await until(() => document.querySelector('.page.on .hero .mode').textContent === 'Manual');
    await sleep(1800);
    assert.strictEqual(siren.S.mode, 'manual', 'keep-alives hold it');
    await page.mouse.up();
    await until(() => document.querySelector('.page.on .hero .mode').textContent === 'Idle');
    await m.shot('siren');
  });
  await t('backgrounding while holding MANUAL releases it (visibility change)', async () => {
    const b = await page.locator('.page.on .hold.manual').boundingBox();
    await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down();
    await until(() => document.querySelector('.page.on .hero .mode').textContent === 'Manual');
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    for (let i = 0; i < 60 && siren.S.mode !== 'idle'; i++) await sleep(50);      // the app also stops polling while hidden, so ask the board itself
    assert.strictEqual(siren.S.mode, 'idle', 'the board was told to stop');
    await page.mouse.up();
    const n = siren.S.calls.length; await sleep(2200);
    assert.strictEqual(siren.S.calls.length, n, 'no polling while the app is in the background');
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await until(() => document.querySelector('.page.on .hero .mode').textContent === 'Idle');
  });
  await t('coming back from the background finds the controls locked', async () => {
    await until(() => document.querySelector('#authChip').textContent.includes('Locked'));
    await page.evaluate(() => { document.querySelector('#authChip').click(); });       // unlock again for the settings tests
    await until(() => document.querySelector('#authChip').textContent.includes('Unlocked'));
  });
  await t('settings: only the changed value is sent, in the board\'s unit', async () => {
    await page.click('.page.on .tabs button:has-text("Settings")');
    await page.waitForSelector('.page.on .fgrid input');
    await page.locator('.page.on .field:has(label:text-is("Duration (s)")) input').first().fill('75');
    await page.click('.page.on button:has-text("Save changes")');
    await page.waitForSelector('.toast:has-text("Settings saved")');
    assert.deepStrictEqual(siren.S.lastSettingsPost, { wailDuration: 75000 });
  });
  await t('Weather Watcher notification settings (ntfy priorities) save as numbers', async () => {
    await nav('ww');
    await page.click('.page.on .tabs button:has-text("Settings")');
    const sel = page.locator('.page.on .field:has(label:text-is("Siren stopped")) select');
    await sel.waitFor(); await sel.selectOption('5');
    await page.click('.page.on button:has-text("Save changes")');
    for (let i = 0; i < 60 && !(ww.S.lastSettingsPost && ww.S.lastSettingsPost.ntfyPriStop); i++) await sleep(50);
    assert.strictEqual(ww.S.lastSettingsPost.ntfyPriStop, 5);
    await m.shot('ww-settings');
  });

  await t('Setup page: phone wording, no firmware/CSV/Windows items, phone-alerts card present', async () => {
    await nav('system'); await sleep(400);
    const r = await page.evaluate(() => {
      const txt = document.querySelector('.page.on').innerText;
      return { windows: /windows/i.test(txt), hello: /hello/i.test(txt), fw: [...document.querySelectorAll('.page.on button')].some((b) => /update firmware/i.test(b.textContent) && getComputedStyle(b).display !== 'none'),
        label: [...document.querySelectorAll('.page.on label')].map((l) => l.textContent).find((x) => /Require/.test(x)), card: !!document.getElementById('ntfyCard'),
        method: getComputedStyle(document.getElementById('authMethod').closest('.field')).display };
    });
    assert.strictEqual(r.windows, false, 'no Windows wording on the phone');
    assert.strictEqual(r.hello, false);
    assert.strictEqual(r.fw, false);
    assert.match(r.label, /fingerprint, face or screen lock/);
    assert.ok(r.card);
    assert.strictEqual(r.method, 'none');
  });

  await t('phone alerts card: fill from the Weather Watcher, validate, save, permissions, test, ntfy app', async () => {
    const card = page.locator('#ntfyCard');
    await card.scrollIntoViewIfNeeded();
    const inputs = card.locator('.fgrid input');
    // status chips come from the (stand-in) native plugin
    await page.waitForSelector('#ntfyCard .chip:has-text("Notifications blocked")');
    await page.waitForSelector('#ntfyCard .chip:has-text("Battery: may be stopped")');
    // enabling with no topic is refused before anything is saved
    await card.locator('#ntfyOn').check();
    await card.locator('button:text-is("Save")').click();
    await page.waitForSelector('#ntfyCard .msg.er:has-text("topic")');
    assert.deepStrictEqual((await m.calls()).filter((c) => c[0] === 'setConfig'), []);
    // a bad server is refused too
    await inputs.nth(0).fill('ntfy.sh'); await inputs.nth(1).fill('mytopic');
    await card.locator('button:text-is("Save")').click();
    await page.waitForSelector('#ntfyCard .msg.er:has-text("https://")');
    // fill from the Weather Watcher (mock: server https://ntfy.sh, topic mytopic, no token)
    await inputs.nth(0).fill(''); await inputs.nth(1).fill('');
    await card.locator('button:text-is("Fill from Weather Watcher")').click();
    await until(() => document.querySelectorAll('#ntfyCard .fgrid input')[1].value === 'mytopic');
    assert.strictEqual(await inputs.nth(0).inputValue(), 'https://ntfy.sh');
    await page.waitForSelector('#ntfyCard .msg.ok:has-text("Press Save")');
    // save with a token: the plugin gets exactly this, and the token field is cleared afterwards
    await inputs.nth(2).fill('tk_secret123');
    await card.locator('button:text-is("Save")').click();
    await page.waitForSelector('#ntfyCard .msg.ok:has-text("Listening for alerts")');
    const saved = (await m.calls()).filter((c) => c[0] === 'setConfig').pop()[1];
    assert.deepStrictEqual(saved, { enabled: true, server: 'https://ntfy.sh', topic: 'mytopic', token: 'tk_secret123' });
    assert.strictEqual(await inputs.nth(2).inputValue(), '');
    assert.match(await inputs.nth(2).getAttribute('placeholder'), /saved/);
    await page.waitForSelector('#ntfyCard .chip:has-text("Listening")');
    // saving again without typing a token must NOT send one (keeps the stored token)
    await card.locator('button:text-is("Save")').click();
    await sleep(400);
    assert.ok(!('token' in (await m.calls()).filter((c) => c[0] === 'setConfig').pop()[1]), 'token omitted = keep');
    // permission + battery helpers, local test, ntfy-app shortcut, board test push
    await card.locator('button:text-is("Allow notifications")').click();
    await page.waitForSelector('#ntfyCard .chip:has-text("Notifications allowed")');
    await card.locator('button:text-is("Allow in background")').click();
    await page.waitForSelector('#ntfyCard .chip:has-text("Battery: allowed")');
    await card.locator('button:text-is("Test on this phone")').click();
    await card.locator('button:text-is("Open in the ntfy app")').click();
    await sleep(300);
    const names = (await m.calls()).map((c) => c[0]);
    for (const n of ['requestNotificationPermission', 'requestBatteryExemption', 'sendLocalTest', 'openNtfyApp']) assert.ok(names.includes(n), n);
    assert.deepStrictEqual((await m.calls()).find((c) => c[0] === 'openNtfyApp')[1], { server: 'https://ntfy.sh', topic: 'mytopic' });
    const before = ww.S.ntfyTests || 0;
    await card.locator('button:text-is("Send a test from the Weather Watcher")').click();
    for (let i = 0; i < 40 && (ww.S.ntfyTests || 0) === before; i++) await sleep(50);
    assert.strictEqual(ww.S.ntfyTests, before + 1);
    await m.shot('setup-ntfy');
  });

  await t('no renderer errors', async () => { assert.deepStrictEqual(m.errors, []); });
  await m.app.close();

  console.log('first launch (nothing saved)');
  const f = await launch({});
  await f.until(() => document.querySelector('.page.on .fgrid input') !== null);
  await sleep(500);
  await f.t('opens Setup pre-filled with each board\'s own factory defaults; nothing saved or sent', async () => {
    assert.ok(await f.page.locator('#nav button[data-page=system].on').count());
    const v = await f.page.evaluate(() => [...document.querySelectorAll('.page.on .card')].slice(0, 2).map((c) => { const i = c.querySelectorAll('.fgrid input'); return [i[0].value, i[1].value, i[1].type]; }));
    assert.deepStrictEqual(v, [['hurricane.local', 'Siren123!', 'password'], ['weather-watcher.local', 'Weather123!', 'password']]);
    assert.strictEqual(await f.page.evaluate(() => window.__HC_TEST__.state.bioCalls), 0);
    await f.shot('first-run');
  });
  await f.t('no renderer errors on first launch', async () => { assert.deepStrictEqual(f.errors, []); });
  await f.app.close();

  siren.close(); ww.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall phone UI checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
