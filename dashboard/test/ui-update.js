'use strict';
// Real Electron app, with the update check pointed at a local fake GitHub:
// sidebar title + credit line, the startup "Update available" button, and the Check for updates card.
// Run: xvfb-run -a node test/ui-update.js
const { _electron: electron } = require('playwright');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGE = 'https://github.com/awwgeez-its-drew/hurricane-controls/releases/tag/';

async function launch(releases) {
  const srv = http.createServer((q, r) => { r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify(releases)); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-upd-'));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + ud],
    env: { ...process.env, HC_TEST_UPDATE_URL: 'http://127.0.0.1:' + srv.address().port + '/releases' },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.waitForSelector('#appVer:not(:empty)');
  return { app, page, srv };
}
const until = async (page, fn, ms = 5000) => { const e = Date.now() + ms; while (Date.now() < e) { if (await page.evaluate(fn)) return true; await sleep(50); } return false; };

(async () => {
  const cur = require('../package.json').version;
  const [maj, min, pat] = cur.split('.').map(Number);
  const newer = `${maj}.${min}.${pat + 1}`;
  let fails = 0;
  const t = async (n, f) => { try { await f(); console.log('  ok   ' + n); } catch (e) { fails++; console.log('  FAIL ' + n + '\n       ' + (e.stack || e)); } };

  let { app, page, srv } = await launch([{ tag_name: 'dashboard-v' + newer, html_url: PAGE + 'dashboard-v' + newer }]);
  await t('sidebar says "Hurricane Siren" and shows the credit line linking to the repo', async () => {
    assert.strictEqual((await page.textContent('.brand b')).trim(), 'Hurricane Siren');
    const c = page.locator('#credit');
    assert.strictEqual((await c.textContent()).replace(/\s+/g, ' ').trim(), 'Created by awwgeez.its.drew · Coded by Claude');
    assert.strictEqual(await c.getAttribute('href'), 'https://github.com/awwgeez-its-drew/hurricane-controls');
    const [v, cr] = await page.evaluate(() => ['#appVer', '#credit'].map((s) => document.querySelector(s).getBoundingClientRect().top));
    assert.ok(cr > v, 'credit sits under the version number');
  });
  await t('startup check shows an "Update available" button when a newer release exists', async () => {
    assert.ok(await until(page, () => !document.querySelector('#updBtn').hidden), 'button appears');
    assert.strictEqual((await page.textContent('#updBtn')).trim(), 'Update available: v' + newer);
  });
  await t('System page: Check for updates reports the newer version and offers the download page', async () => {
    await page.click('#nav button[data-page=system]');
    await page.click('#updCheck');
    assert.ok(await until(page, () => /is available/.test(document.querySelector('#updMsg').textContent)));
    assert.ok(/available/.test(await page.textContent('#updMsg')) && (await page.textContent('#updMsg')).includes(newer));
    assert.ok(await page.locator('.page.on button:has-text("Open download page")').isVisible());
  });
  await app.close(); srv.close();

  ({ app, page, srv } = await launch([{ tag_name: 'dashboard-v' + cur, html_url: PAGE + 'dashboard-v' + cur }]));
  await t('no button at startup when up to date; manual check says so', async () => {
    await sleep(800);
    assert.strictEqual(await page.evaluate(() => document.querySelector('#updBtn').hidden), true);
    await page.click('#nav button[data-page=system]');
    await page.click('#updCheck');
    assert.ok(await until(page, () => /up to date/.test(document.querySelector('#updMsg').textContent)));
    assert.ok(!(await page.locator('.page.on button:has-text("Open download page")').isVisible()));
  });
  await app.close(); srv.close();

  console.log(fails ? `\n${fails} FAILED` : '\nall update checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
