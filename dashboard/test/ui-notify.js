'use strict';
// Real Electron app + mock boards: the system-notification rules fire from live state, and the
// Notifications card on the System page controls them. HC_TEST_NOTIFY_LOG makes the app write each
// notification to a file instead of showing a Windows toast (ignored in a packaged build).
// Run: xvfb-run -a node test/ui-notify.js
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { createSiren, createWW } = require('./mock-boards');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const siren = await createSiren();
  const ww = await createWW();
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-nt-'));
  const log = path.join(ud, 'notifications.jsonl');
  const b64 = (s) => 'plain:' + Buffer.from(s).toString('base64');
  const cfgFile = path.join(ud, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    siren: { host: siren.host, password: b64('Siren123!') }, ww: { host: ww.host, password: b64('Weather123!') },
    security: { requireAuth: false },
  }));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + ud],
    env: { ...process.env, HC_TEST_NOTIFY_LOG: log },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1360, height: 860 });
  const events = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const waitEvent = async (re, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const e = events().find((x) => re.test(x.title)); if (e) return e; await sleep(100); }
    throw new Error('no notification matching ' + re + '; got ' + JSON.stringify(events().map((e) => e.title)));
  };
  const cmd = (mode) => page.evaluate((m) => hc.req('siren', 'POST', '/cmd', { mode: m }, m === 'stop' ? { priority: true } : undefined), mode);
  let fails = 0;
  const t = async (n, f) => { try { await f(); console.log('  ok   ' + n); } catch (e) { fails++; console.log('  FAIL ' + n + '\n       ' + (e.stack || e)); } };

  // both boards online and baselined before we change anything
  for (let i = 0; i < 100; i++) { const s = await page.evaluate(() => hc.state()); if (s.siren.conn === 'online' && s.ww.conn === 'online' && s.siren.data.status && s.ww.data.status) break; await sleep(100); }
  await sleep(600);

  await t('starting the siren, then stopping it, each raise a notification (and nothing at startup)', async () => {
    assert.deepStrictEqual(events(), [], 'silent while baselining');
    assert.strictEqual((await cmd('wail')).status, 200);
    await waitEvent(/^Siren started: Wail/);
    await cmd('stop');
    await waitEvent(/^Siren stopped/);
  });
  await t('a new Tornado Emergency alert raises a notification by that name', async () => {
    ww.S.currentAlerts.push({ id: 'te1', event: 'Tornado Warning', tag: 'CATASTROPHIC', headline: 'Take cover now', areaDesc: 'Parker, TX', exp: Math.floor(Date.now() / 1000) + 3600, color: 'purple', tag2: '', triggered: true });
    const e = await waitEvent(/New alert: Tornado Emergency/);
    assert.strictEqual(e.cat, 'alerts'); assert.ok(/Take cover/.test(e.body));
  });
  await t('Notifications card: per-event switch stops those notifications, the setting is saved, test button works', async () => {
    await page.click('#nav button[data-page=system]');
    await page.waitForSelector('#notifyCard');
    assert.ok(await page.locator('#nt_siren').isChecked());
    await page.locator('#ntf_siren label').click();
    for (let i = 0; i < 40 && JSON.parse(fs.readFileSync(cfgFile, 'utf8')).notify?.siren !== false; i++) await sleep(50);
    assert.strictEqual(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).notify.siren, false, 'saved to config');
    const before = events().length;
    await cmd('wail'); await sleep(2500); await cmd('stop'); await sleep(2500);
    assert.strictEqual(events().length, before, 'siren notifications are off');
    await page.click('#notifyTest');
    await waitEvent(/Hurricane Siren test/);
    await page.locator('#ntf_enabled label').click();
    assert.ok(await page.locator('#nt_alerts').isDisabled(), 'master off greys out the rest');
  });
  await t('a board that stops answering is announced offline after repeated failures', async () => {
    await page.locator('#ntf_enabled label').click();            // master back on
    await sleep(300);
    ww.close();
    await waitEvent(/Weather Watcher is offline/, 40000);
  });

  await app.close(); siren.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall notification checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
