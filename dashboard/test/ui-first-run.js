'use strict';
// First launch with nothing saved: the Connections page comes up pre-filled with each board's
// factory defaults, and nothing is saved (or sent anywhere) until "Save & connect" is pressed.
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-first-'));
  const cfgFile = path.join(ud, 'config.json');
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + ud] });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1360, height: 860 });
  let fails = 0;
  const t = async (name, fn) => { try { await fn(); console.log('  ok   ' + name); } catch (e) { fails++; console.log('  FAIL ' + name + '\n       ' + (e.message || e)); } };
  const vals = () => page.evaluate(() => [...document.querySelectorAll('.page.on .card')].slice(0, 2).map((c) => {
    const inputs = c.querySelectorAll('.fgrid input'); return { host: inputs[0].value, pw: inputs[1].value, type: inputs[1].type, note: !c.querySelector('p.hint[hidden]') && /factory defaults/.test(c.innerText) };
  }));

  await t('first run opens Connections with each board pre-filled with its own factory defaults', async () => {
    await page.waitForSelector('.page.on .fgrid input');
    await sleep(400);
    assert.ok(await page.locator('#nav button[data-page=system].on').count(), 'starts on Connections');
    const v = await vals();
    assert.deepStrictEqual(v.map((x) => [x.host, x.pw]), [['hurricane.local', 'Siren123!'], ['weather-watcher.local', 'Weather123!']]);
    assert.deepStrictEqual(v.map((x) => x.type), ['password', 'password'], 'passwords stay masked');
    assert.ok(v.every((x) => x.note), 'a note says these are the factory defaults');
  });
  await t('nothing is saved yet (no config on disk, nothing connected)', async () => {
    assert.strictEqual(fs.existsSync(cfgFile), false);
    const st = await page.evaluate(() => hc.cfgGet());
    assert.deepStrictEqual([st.siren.host, st.siren.hasPassword, st.ww.host, st.ww.hasPassword], ['', false, '', false]);
  });
  await t('leaving and returning to the page keeps what was typed (no re-prefill over edits)', async () => {
    await page.locator('.page.on .fgrid input >> nth=0').fill('192.168.1.50');
    await page.click('#nav button[data-page=overview]'); await page.click('#nav button[data-page=system]'); await sleep(400);
    assert.strictEqual((await vals())[0].host, '192.168.1.50');
  });
  await t('Save & connect stores both boards; the pre-fill note goes away and passwords are cleared from the form', async () => {
    await page.locator('.page.on .fgrid input >> nth=0').fill('hurricane.local');
    await page.locator('.page.on button:has-text("Save & connect") >> nth=0').click();
    await page.locator('.page.on button:has-text("Save & connect") >> nth=1').click();
    for (let i = 0; i < 40 && !fs.existsSync(cfgFile); i++) await sleep(50);
    const raw = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    const dec = (v) => Buffer.from(v.replace(/^plain:/, ''), 'base64').toString();
    assert.deepStrictEqual([raw.siren.host, raw.ww.host], ['hurricane.local', 'weather-watcher.local']);
    if (raw.siren.password.startsWith('plain:')) assert.deepStrictEqual([dec(raw.siren.password), dec(raw.ww.password)], ['Siren123!', 'Weather123!']);
    else assert.ok(raw.siren.password.startsWith('enc:') && raw.ww.password.startsWith('enc:'));
    await sleep(500);
    const v = await vals();
    assert.deepStrictEqual(v.map((x) => x.pw), ['', ''], 'passwords cleared from the form');
    assert.ok(v.every((x) => !x.note));
    const st = await page.evaluate(() => hc.cfgGet());
    assert.deepStrictEqual([st.siren.prefill, st.ww.prefill, st.siren.hasPassword, st.ww.hasPassword], [null, null, true, true]);
  });
  await app.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall first-run checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
