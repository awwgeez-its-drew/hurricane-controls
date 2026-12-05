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
  const pickSrc = path.join(ud, 'my-own-sound.wav');          // stands in for the file the user would choose
  fs.copyFileSync(path.join(__dirname, '..', 'sounds', 'chime.wav'), pickSrc);
  fs.writeFileSync(cfgFile, JSON.stringify({
    siren: { host: siren.host, password: b64('Siren123!') }, ww: { host: ww.host, password: b64('Weather123!') },
    security: { requireAuth: false },
  }));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + ud],
    env: { ...process.env, HC_TEST_NOTIFY_LOG: log, HC_TEST_PICK_SOUND: pickSrc },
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
    await page.click('#navApp');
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

  await t('Sounds: defaults per event, choose a bundled sound, use my own file, volume, off; the log records what would play', async () => {
    const saved = () => JSON.parse(fs.readFileSync(cfgFile, 'utf8')).notify.sound;
    const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await sleep(50); };
    await page.click('#navApp');
    await page.waitForSelector('#snd_alerts');
    if (!(await page.locator('#nt_siren').isChecked())) await page.locator('#ntf_siren label').click();   // an earlier test turned it off
    assert.strictEqual(await page.locator('#snd_siren').inputValue(), 'siren');
    assert.strictEqual(await page.locator('#snd_alerts').inputValue(), 'alert');
    assert.strictEqual(await page.locator('#snd_boards').inputValue(), 'link');
    assert.strictEqual(await page.locator('#snd_problems').inputValue(), 'caution');
    await page.selectOption('#snd_alerts', 'chime');
    await until(() => (saved() || {}).alerts && saved().alerts.id === 'chime');
    assert.strictEqual(saved().alerts.id, 'chime');
    // my own file: copied into the app's data folder, shown by name, the "Choose file" button appears
    await page.selectOption('#snd_boards', 'custom');
    await until(() => (saved() || {}).boards && saved().boards.id === 'custom');
    assert.strictEqual(saved().boards.id, 'custom');
    assert.strictEqual(saved().boards.file, 'custom-boards.wav');
    assert.strictEqual(saved().boards.name, 'my-own-sound.wav');
    assert.ok(fs.existsSync(path.join(ud, 'sounds', 'custom-boards.wav')), 'copied next to the config');
    assert.ok(await page.locator('#sndc_boards').isVisible());
    assert.ok(/my-own-sound/.test(await page.locator('#sndn_boards').textContent()));
    // volume
    await page.evaluate(() => { const v = document.getElementById('snd_volume'); v.value = '30'; v.dispatchEvent(new Event('change')); });
    await until(() => saved().volume === 0.3);
    assert.strictEqual(saved().volume, 0.3);
    // preview and the test notification report the chosen sound
    await page.click('#sndp_alerts');
    for (let i = 0; i < 40 && !events().some((e) => e.preview === 'alerts'); i++) await sleep(50);
    assert.strictEqual(events().find((e) => e.preview === 'alerts').sound, 'chime');
    await page.click('#notifyTest');
    for (let i = 0; i < 40 && !events().some((e) => e.title === 'Hurricane Siren test' && e.sound === 'chime'); i++) await sleep(50);
    assert.ok(events().some((e) => e.title === 'Hurricane Siren test' && e.sound === 'chime'), 'test notification uses the alerts sound');
    // off
    await page.selectOption('#snd_siren', 'off');
    await until(() => saved().siren.id === 'off');
    const n = events().length;
    await cmd('wail');
    await until(() => events().slice(n).some((e) => /^Siren started/.test(e.title || '')));
    assert.strictEqual(events().slice(n).find((e) => /^Siren started/.test(e.title || '')).sound, 'off');
    await cmd('stop');
  });
  await t('a config with no sound settings (older app) loads the defaults', async () => {
    const d = await page.evaluate(() => hc.notifyGet());
    assert.ok(d.bundled.length >= 4 && d.sound.volume >= 0 && d.sound.volume <= 1);
  });

  await app.close(); siren.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall notification checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
