'use strict';
// End-to-end: real Electron app + mock boards, driven with Playwright.
// Run:  xvfb-run -a node test/ui-smoke.js        (see package.json "test:ui")
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { createSiren, createWW } = require('./mock-boards');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shotDir = process.env.SHOTS || '';

(async () => {
  const siren = await createSiren();
  const ww = await createWW();
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-ud-'));
  const b64 = (s) => 'plain:' + Buffer.from(s).toString('base64');
  fs.writeFileSync(path.join(ud, 'config.json'), JSON.stringify({
    siren: { host: siren.host, password: b64('Siren123!') }, ww: { host: ww.host, password: b64('Weather123!') },
  }));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + ud],
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.setViewportSize({ width: 1360, height: 860 });
  // Playwright's waitForFunction string-evals in the page, which the app's strict
  // CSP (no unsafe-eval) rightly blocks - poll with evaluate() instead.
  const waitFn = async (fn, _arg, opts = {}) => {
    const end = Date.now() + (opts.timeout || 5000);
    for (;;) {
      if (await page.evaluate(fn)) return;
      if (Date.now() > end) throw new Error('waitFn timed out: ' + String(fn).slice(0, 120));
      await sleep(50);
    }
  };
  let fails = 0;
  const t = async (name, fn) => { try { await fn(); console.log('  ok   ' + name); } catch (e) { fails++; console.log('  FAIL ' + name + '\n       ' + (e.message || e)); } };
  const shot = async (n) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, n + '.png') }); };
  const hold = async (sel, ms) => {
    const b = await page.locator(sel).first().boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down(); await sleep(ms); await page.mouse.up();
  };

  await t('both boards come online', async () => {
    await waitFn(() => document.querySelector('#topSiren').textContent.includes('online') && document.querySelector('#topWw').textContent.includes('online'), null, { timeout: 10000 });
  });
  await t('overview shows idle siren + active tornado warning', async () => {
    await page.waitForSelector('.hero .mode:has-text("Idle")');
    await shot('overview');
  });
  await t('overview banner: color-coded, warnings ranked above watches, sits above the cards', async () => {
    const b = page.locator('.page.on .warnbanner');
    assert.strictEqual(await b.getAttribute('data-sev'), 'red');
    assert.match(await b.locator('.wb-head').innerText(), /1 warning and 1 watch/i);
    const rows = b.locator('.wrow');
    assert.strictEqual(await rows.count(), 2);
    assert.ok((await rows.nth(0).getAttribute('class')).includes('red'));
    assert.ok((await rows.nth(1).getAttribute('class')).includes('yellow'));
    assert.match(await rows.nth(1).innerText(), /WATCH/);
    const bb = await b.boundingBox(), card = await page.locator('.page.on .card').first().boundingBox(), top = await page.locator('#top').boundingBox();
    assert.ok(bb.y >= top.y + top.height - 1 && bb.y + bb.height <= card.y, 'banner is between the top bar and the cards');
    assert.strictEqual(await page.locator('#topAlerts .alertchip').count(), 0, 'no chip on overview');
  });
  await t('a CATASTROPHIC tornado warning reads "Tornado Emergency" (new firmware name and old raw name)', async () => {
    const orig = ww.S.currentAlerts;
    const exp = Math.floor(Date.now() / 1000) + 3000;
    for (const raw of ['Tornado Emergency', 'Tornado Warning']) {          // new firmware / older firmware
      ww.S.currentAlerts = [{ id: 'e1', event: raw, headline: 'h', areaDesc: 'Parker, TX', exp, color: 'purple', tag: 'CATASTROPHIC', triggered: true, mode: 'ATTACK' }];
      await waitFn(() => document.querySelector('.page.on .wrow .ev') && document.querySelector('.page.on .wrow .ev').textContent === 'Tornado Emergency', null, { timeout: 5000 });
      assert.strictEqual(await page.locator('.page.on .warnbanner').getAttribute('data-sev'), 'purple');
      assert.ok(await page.locator('.page.on .wrow.purple .tag:has-text("CATASTROPHIC")').count(), 'tag kept');
    }
    // a plain (non-catastrophic) Tornado Warning keeps its name
    ww.S.currentAlerts = [{ id: 'e2', event: 'Tornado Warning', headline: 'h', areaDesc: 'x', exp, color: 'red', tag: 'CONFIRMED', triggered: false }];
    await waitFn(() => document.querySelector('.page.on .wrow .ev') && document.querySelector('.page.on .wrow .ev').textContent === 'Tornado Warning', null, { timeout: 5000 });
    ww.S.currentAlerts = orig;
    await waitFn(() => document.querySelectorAll('.page.on .wrow').length === 2, null, { timeout: 5000 });
  });
  await t('PDS shows as its own pill in addition to the damage tag, on watches and warnings alike', async () => {
    const orig = ww.S.currentAlerts;
    const exp = Math.floor(Date.now() / 1000) + 3000;
    ww.S.currentAlerts = [
      { id: 'p1', event: 'Tornado Warning', headline: 'h', areaDesc: 'Parker, TX', exp, color: 'red', tag: 'CONFIRMED', pds: true, triggered: false },
      { id: 'p2', event: 'Tornado Watch', headline: 'h', areaDesc: 'Parker, TX', exp, color: 'red', tag: '', pds: true, triggered: false },
      { id: 'p3', event: 'Severe Thunderstorm Watch', headline: 'h', areaDesc: 'Parker, TX', exp, color: 'yellow', tag: '', triggered: false },
    ];
    await waitFn(() => document.querySelectorAll('.page.on .wrow').length === 3, null, { timeout: 5000 });
    const rows = page.locator('.page.on .warnbanner .wrow');
    assert.strictEqual(await rows.nth(0).locator('.tag').count(), 2, 'warning keeps its damage tag and gains PDS');
    assert.strictEqual(await rows.nth(0).locator('.tag:has-text("CONFIRMED")').count(), 1);
    assert.strictEqual(await rows.nth(0).locator('.tag.pds:has-text("PDS")').count(), 1);
    const watch = page.locator('.page.on .warnbanner .wrow:has-text("Tornado Watch")');
    assert.strictEqual(await watch.locator('.tag.pds').count(), 1, 'a PDS watch is labelled too');
    assert.strictEqual(await page.locator('.page.on .warnbanner .wrow:has-text("Severe Thunderstorm Watch") .tag.pds').count(), 0, 'no PDS pill without the flag');
    ww.S.currentAlerts = orig;
    await waitFn(() => document.querySelectorAll('.page.on .wrow').length === 2, null, { timeout: 5000 });
    assert.strictEqual(await page.locator('.page.on .warnbanner .tag.pds').count(), 0, 'older boards (no pds field) show no pill');
  });
  await t('control buttons are large and solid (fully opaque)', async () => {
    const m = await page.evaluate(() => {
      const b = document.querySelector('.page.on .modes.big .hold.wail'); const c = getComputedStyle(b);
      return { h: b.getBoundingClientRect().height, op: c.opacity, bg: c.backgroundColor };
    });
    assert.ok(m.h >= 120, 'height ' + m.h);
    const clipped = await page.evaluate(() => [...document.querySelectorAll('.page.on .modes.big .hold span')].filter((x) => x.scrollWidth > x.parentElement.clientWidth).map((x) => x.textContent));
    assert.deepStrictEqual(clipped, [], 'label text clipped: ' + clipped);
    assert.strictEqual(m.op, '1');
    assert.ok(!/rgba\(.*,\s*0?\.\d+\)/.test(m.bg), 'bg ' + m.bg);
  });

  await t('waveforms above the labels have the right shapes', async () => {
    const shapes = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.page.on .modes .hold svg.wf')].map((sv) => {
      const label = sv.parentElement.querySelector('span').textContent;
      const ys = sv.querySelector('polyline').getAttribute('points').split(' ').map((p) => parseFloat(p.split(',')[1]));
      const sibs = [...sv.parentElement.children].map((c) => c.tagName);
      return [label, { ys, wfBeforeLabel: sibs.indexOf('svg') < sibs.indexOf('SPAN') }];
    })));
    assert.deepStrictEqual(Object.keys(shapes).sort(), ['ATTACK', 'FAST WAIL', 'WAIL']);
    // y is inverted (small y = high). count local "highs" as peaks that rise clearly above the baseline
    const peaks = (ys) => { let n = 0, up = false; const lo = Math.max(...ys), hi = Math.min(...ys), mid = (lo + hi) / 2; for (const y of ys) { if (y < mid && !up) { n++; up = true; } if (y >= mid) up = false; } return n; };
    const lo = (ys) => ys[0] > (Math.max(...ys) + Math.min(...ys)) / 2;
    for (const k of Object.keys(shapes)) assert.ok(shapes[k].wfBeforeLabel, k + ' waveform sits above its label');
    // WAIL: starts low, ends high, never dips back (monotonic rise)
    const w = shapes['WAIL'].ys; assert.ok(lo(w) && w[w.length - 1] < w[0] - 20, 'wail starts low and ends high');
    for (let i = 1; i < w.length; i++) assert.ok(w[i] <= w[i - 1] + 1e-6, 'wail never falls');
    assert.strictEqual(peaks(shapes['ATTACK'].ys), 2, 'attack: low-high-low twice');
    assert.strictEqual(peaks(shapes['FAST WAIL'].ys), 3, 'fast wail: low-high-low three times');
    for (const k of ['ATTACK', 'FAST WAIL']) { const y = shapes[k].ys; assert.ok(lo(y) && y[y.length - 1] > (Math.max(...y) + Math.min(...y)) / 2, k + ' starts and ends low'); }
  });
  await t('Siren page: GROWL has a square waveform with many oscillations; MANUAL has none', async () => {
    await page.click('#nav button[data-page=siren]');
    const g = await page.evaluate(() => { const b = [...document.querySelectorAll('.page.on .modes .hold')].find((x) => x.textContent.includes('GROWL'));
      const ys = b.querySelector('svg.wf polyline').getAttribute('points').split(' ').map((p) => p.split(',').map(parseFloat));
      const levels = [...new Set(ys.map((p) => Math.round(p[1])))];
      let flips = 0; for (let i = 1; i < ys.length; i++) if (Math.round(ys[i][1]) !== Math.round(ys[i - 1][1])) flips++;
      const verticals = ys.every((p, i) => i === 0 || p[0] === ys[i - 1][0] || p[1] === ys[i - 1][1]);   // only horizontal/vertical segments
      return { levels: levels.length, flips, verticals, manualHasWave: !![...document.querySelectorAll('.page.on .modes .hold')].find((x) => x.textContent.includes('MANUAL')).querySelector('svg.wf') }; });
    assert.strictEqual(g.levels, 2, 'two levels only (square)'); assert.ok(g.flips >= 16, 'many oscillations: ' + g.flips); assert.ok(g.verticals, 'axis-aligned edges');
    assert.strictEqual(g.manualHasWave, false);
    await page.click('#nav button[data-page=overview]');
  });
  await t('persistent E-stop reminder text is gone (sidebar and Siren page)', async () => {
    assert.strictEqual(await page.locator('#side').innerText().then((t) => /E-stop|safety device/i.test(t)), false);
    await page.click('#nav button[data-page=siren]');
    assert.strictEqual(await page.locator('.page.on').innerText().then((t) => /within reach|can injure/i.test(t)), false);
    await page.click('#nav button[data-page=overview]');
  });
  await t('no STOP tile in the mode grid; the bar is the one STOP control', async () => {
    assert.strictEqual(await page.locator('.page.on .modes .hold:has-text("STOP")').count(), 0);
    assert.strictEqual(await page.locator('button:has-text("STOP")').count(), 1);
  });
  await t('STOP bar: full width, pinned to the bottom, enabled on EVERY page even when idle', async () => {
    for (const pg of ['overview', 'siren', 'ww', 'system', 'app']) {
      await page.click('#side button[data-page=' + pg + ']');
      const m = await page.evaluate(() => { const b = document.querySelector('#gStop'), r = b.getBoundingClientRect(), mn = document.querySelector('#main').getBoundingClientRect();
        return { disabled: b.disabled, w: r.width, mainW: mn.width, bottom: r.bottom, winH: window.innerHeight, h: r.height, visible: r.height > 0 }; });
      assert.strictEqual(m.disabled, false, pg + ' disabled');
      assert.ok(Math.abs(m.w - m.mainW) < 1.5, pg + ' width ' + m.w + ' vs ' + m.mainW);
      assert.ok(Math.abs(m.bottom - m.winH) < 1.5, pg + ' pinned to bottom');
      assert.ok(m.h >= 70, pg + ' height ' + m.h);
    }
    await page.click('#nav button[data-page=overview]');
  });
  await t('STOP is sent even though the dashboard shows the siren as idle', async () => {
    assert.strictEqual(siren.S.mode, 'idle');
    siren.S.cmds = [];
    await hold('#gStop', 150); await sleep(400);
    assert.deepStrictEqual(siren.S.cmds, [], 'a short press sends nothing');
    await hold('#gStop', 700);
    for (let i = 0; i < 40 && !siren.S.cmds.includes('stop'); i++) await sleep(50);
    assert.ok(siren.S.cmds.includes('stop'), 'stop command reached the board');
    await page.waitForSelector('.toast:has-text("STOP command sent")');
  });
  await t('waves: none while idle, running while sounding (hero art present)', async () => {
    const idle = await page.evaluate(() => { const h = document.querySelector('.page.on .hero'); return { sound: h.dataset.sound, anim: getComputedStyle(h.querySelector('.wave')).animationName, img: !!h.querySelector('.siren-art img') }; });
    assert.deepStrictEqual(idle, { sound: 'off', anim: 'none', img: true });
  });
  await t('a short press does NOT start the siren (hold-to-confirm)', async () => {
    await hold('.modes .hold.wail >> visible=true', 300);
    await sleep(700);
    assert.strictEqual(siren.S.mode, 'idle');
  });
  await t('holding WAIL for 1 s starts it; relays and timer reflect it', async () => {
    await hold('.modes .hold.wail >> visible=true', 1300);
    await page.waitForSelector('.hero .mode:has-text("Wail")', { timeout: 4000 });
    assert.strictEqual(siren.S.mode, 'wail');
    await page.waitForSelector('.relay.on >> nth=0');
    const w = await page.evaluate(() => { const h = document.querySelector('.page.on .hero'); const a = getComputedStyle(h.querySelector('.wave'));
      return { sound: h.dataset.sound, anim: a.animationName, dur: a.animationDuration, wave: getComputedStyle(h).getPropertyValue('--wave').trim() }; });
    assert.deepStrictEqual({ sound: w.sound, anim: w.anim, dur: w.dur }, { sound: 'on', anim: 'soundwave', dur: '2.4s' });
    await sleep(600); await shot('running');
  });
  await t('global STOP: short press does nothing, 0.4 s hold stops', async () => {
    await hold('#gStop', 150); await sleep(500);
    assert.strictEqual(siren.S.mode, 'wail');
    await hold('#gStop', 700);
    await waitFn(() => document.querySelector('.hero .mode').textContent === 'Idle', null, { timeout: 4000 });
    assert.strictEqual(siren.S.mode, 'idle');
  });

  await t('Siren page: MANUAL sounds only while held, keep-alives flow, release stops', async () => {
    await page.click('#nav button[data-page=siren]');
    assert.match(await page.locator('#topAlerts .alertchip').innerText(), /2 active alerts/);
    const b = page.locator('.page.on .hold.manual');
    const bb = await b.boundingBox();
    await page.mouse.move(bb.x + 20, bb.y + 20); await page.mouse.down();
    await waitFn(() => document.querySelector('.page.on .hero .mode').textContent === 'Manual', null, { timeout: 4000 });
    const before = siren.S.calls.filter((c) => c === 'POST /cmd').length;
    await sleep(1800);
    const ka = siren.S.calls.filter((c) => c === 'POST /cmd').length - before;
    assert.ok(ka >= 2, 'keep-alives sent: ' + ka);
    assert.strictEqual(siren.S.mode, 'manual', 'still sounding while held (no failsafe trip)');
    assert.strictEqual(await page.locator('.page.on .hero[data-sound=on]').count(), 1, 'waves on the Siren page too');
    await page.mouse.up();
    await waitFn(() => document.querySelector('.page.on .hero .mode').textContent === 'Idle', null, { timeout: 4000 });
    assert.strictEqual(siren.S.mode, 'idle');
  });
  await t('window blur while holding MANUAL releases it', async () => {
    const b = page.locator('.page.on .hold.manual'); const bb = await b.boundingBox();
    await page.mouse.move(bb.x + 20, bb.y + 20); await page.mouse.down();
    await waitFn(() => document.querySelector('.page.on .hero .mode').textContent === 'Manual', null, { timeout: 4000 });
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await waitFn(() => document.querySelector('.page.on .hero .mode').textContent === 'Idle', null, { timeout: 4000 });
    await page.mouse.up();
  });

  await t('Lock Panel Controls: renamed, yellow/red closed when locked, green/green open when unlocked', async () => {
    await page.click('.page.on .tabs button:has-text("Control")');
    const read = () => page.evaluate(() => { const b = document.querySelector('.page.on .lockbtn2'); const sv = b.querySelector('svg.lockicon'); const c = sv.querySelectorAll('circle');
      return { text: b.querySelector('b').textContent, state: sv.dataset.state, face: c[1].getAttribute('fill'), lock: sv.querySelector('rect').getAttribute('fill'), shackle: sv.querySelector('path').getAttribute('d'), label: sv.getAttribute('aria-label') }; });
    let r = await read();
    assert.deepStrictEqual(r, { text: 'Lock Panel Controls', state: 'unlocked', face: '#22C55E', lock: '#22C55E', shackle: 'M32 34.5v-3.5a4 4 0 0 1 7.6-1.8', label: 'Panel controls unlocked' });
    await page.click('.page.on .lockbtn2');
    await waitFn(() => document.querySelector('.page.on .lockbtn2 svg').dataset.state === 'locked');
    r = await read();
    assert.deepStrictEqual(r, { text: 'Unlock Panel Controls', state: 'locked', face: '#FACC15', lock: '#EF4444', shackle: 'M32 34.5v-3.5a4 4 0 0 1 8 0v3.5', label: 'Panel controls locked' });
    assert.ok(await page.locator('.page.on .chip:has-text("Panel controls locked")').count());
    await shot('lock-locked');
    await page.click('.page.on .lockbtn2');
    await waitFn(() => document.querySelector('.page.on .lockbtn2 svg').dataset.state === 'unlocked');
    await shot('lock-unlocked');
  });
  await t('Component test: needs TEST MODE; hold energises one relay; release de-energises', async () => {
    await page.click('.page.on .tabs button:has-text("Component test")');
    assert.ok(await page.locator('.page.on .comp >> nth=0').isDisabled(), 'disabled without test mode');
    await page.click('.page.on button:has-text("Turn TEST MODE on")');
    await page.click('#modal button:has-text("Turn on")');
    await page.waitForSelector('.page.on .tm-banner:visible');
    assert.strictEqual(siren.S.testMode, true);
    const c = page.locator('.page.on .comp >> nth=1'); const bb = await c.boundingBox();
    await page.mouse.move(bb.x + 20, bb.y + 20); await page.mouse.down();
    await sleep(1500);
    assert.deepStrictEqual(siren.S.relays, [0, 1, 0]);
    await page.mouse.up(); await sleep(500);
    assert.deepStrictEqual(siren.S.relays, [0, 0, 0]);
    await shot('test-mode');
    await page.click('.page.on button:has-text("Turn TEST MODE off")');
    await waitFn(() => !document.querySelector('.page.on .tm-banner') || document.querySelector('.page.on .tm-banner').hidden);
  });

  await t('Run log tab lists the runs', async () => {
    await page.click('.page.on .tabs button:has-text("Run log")');
    await page.waitForSelector('.page.on table tbody tr');
    assert.ok(await page.locator('.page.on table tbody tr').count() >= 1);
    await shot('runlog');
  });

  await t('Settings: editing one value POSTs only that value (in ms)', async () => {
    await page.click('.page.on .tabs button:has-text("Settings")');
    await page.waitForSelector('.page.on .fgrid input');
    const inp = page.locator('.page.on .field:has(label:text-is("Duration (s)")) input').first();
    await inp.fill('90');
    await page.click('.page.on button:has-text("Save changes")');
    await page.waitForSelector('.toast:has-text("Settings saved")');
    assert.deepStrictEqual(siren.S.lastSettingsPost, { wailDuration: 90000 });
    await shot('siren-settings');
  });
  await t('Settings: out-of-range value is blocked client-side', async () => {
    const inp = page.locator('.page.on .field:has(label:text-is("Duration (s)")) input').first();
    siren.S.lastSettingsPost = null;
    await inp.fill('0.2');
    await page.click('.page.on button:has-text("Save changes")');
    await sleep(300);
    assert.strictEqual(siren.S.lastSettingsPost, null);
    assert.ok(await page.locator('.page.on .field.err').count());
    await inp.fill('90'); // restore
  });

  await t('Weather Watcher page: status, alerts, siren-mode setting save', async () => {
    await page.click('#nav button[data-page=ww]');
    await page.waitForSelector('.page.on .alert:has-text("Tornado Warning")');
    await page.waitForSelector('.page.on td:has-text("TRIGGERED")');
    await shot('ww-status');
    await page.click('.page.on .tabs button:has-text("Settings")');
    const sel = page.locator('.page.on .field:has(label:text-is("Tornado Warning - radar indicated")) select');
    await sel.waitFor();
    await sel.selectOption('FASTWAIL');
    await page.click('.page.on button:has-text("Save changes")');
    await page.waitForSelector('.toast:has-text("Settings saved")');
    assert.deepStrictEqual(ww.S.lastSettingsPost, { tornadoUnconfirmedMode: 'FASTWAIL' });
    await shot('ww-settings');
  });
  await t('WW: other-extreme checklist round-trips', async () => {
    const box = page.locator('.page.on .checks input[value=EVAC]');
    await box.check();
    await page.click('.page.on button:has-text("Save changes")');
    await page.waitForSelector('.toast:has-text("Settings saved") >> nth=-1');
    assert.strictEqual(ww.S.lastSettingsPost.otherExtremeIncluded, 'FIRE,HAZMAT,EVAC');
  });
  await t('WW: ntfy priorities are sent as numbers', async () => {
    await page.click('.page.on .tabs button:has-text("Settings")');
    const sel = page.locator('.page.on .field:has(label:text-is("Siren stopped")) select');
    await sel.selectOption('5');
    await page.click('.page.on button:has-text("Save changes")');
    await sleep(500);
    assert.strictEqual(ww.S.lastSettingsPost.ntfyPriStop, 5);
  });

  await t('Connections page: wrong password is reported, not retried', async () => {
    await page.click('#nav button[data-page=system]');
    const pw = page.locator('.page.on input[type=password] >> nth=0');
    await pw.fill('Wrong123!');
    const logins = () => siren.S.calls.filter((c) => c === 'POST /auth/login').length;
    const before = logins();
    await page.locator('.page.on button:has-text("Save & connect") >> nth=0').click();
    await waitFn(() => document.querySelector('#topSiren').textContent.includes('wrong password'), null, { timeout: 8000 });
    await sleep(2500);
    assert.ok(logins() - before <= 2, 'login attempts after bad password: ' + (logins() - before));
    await shot('connections-badpw');
    await pw.fill('Siren123!');
    await page.locator('.page.on button:has-text("Save & connect") >> nth=0').click();
    await waitFn(() => document.querySelector('#topSiren').textContent.includes('online'), null, { timeout: 8000 });
  });

  await t('Restart board action (with confirm)', async () => {
    await page.locator('.page.on button:has-text("Restart board") >> nth=1').click();
    await page.click('#modal button:has-text("Restart")');
    await page.waitForSelector('.toast:has-text("Restarting")');
    assert.strictEqual(ww.S.restarted, 1);
  });

  await t('STOP failure is loud: board unreachable => "STOP NOT SENT" + hardware E-stop reminder', async () => {
    siren.close();
    await page.click('#nav button[data-page=overview]');
    await hold('#gStop', 700);
    await page.waitForSelector('.toast:has-text("STOP NOT SENT")', { timeout: 15000 });
    assert.ok(await page.locator('.toast:has-text("hardware E-stop")').count());
    assert.strictEqual(await page.evaluate(() => document.querySelector('#gStop').disabled), false, 'still enabled while offline');
  });
  await t('no renderer errors', async () => { assert.deepStrictEqual(errors, []); });

  await app.close();
  siren.close(); ww.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall UI checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
