'use strict';
// The boards' own web UI must show the SAME run-mode waveform icons as the desktop dashboard.
// We pull the real MAIN_HTML / TEST_HTML out of ../../src/webserver.h, render them in a hidden
// Electron window (device network calls stubbed), and compare the drawn shapes point-for-point
// with the desktop app's waveSvg() (renderer/pages.js).
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const header = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'webserver.h'), 'utf8');
const grab = (name) => { const m = new RegExp('static const char ' + name + '\\[\\] PROGMEM = R"rawliteral\\(([\\s\\S]*?)\\)rawliteral";').exec(header); assert.ok(m, name + ' not found'); return m[1]; };
const pagesSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'pages.js'), 'utf8');
const waveSrc = pagesSrc.slice(pagesSrc.indexOf('function waveSvg(kind) {'), pagesSrc.indexOf('// Round panel button'));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-web-'));
  const files = { main: path.join(dir, 'main.html'), test: path.join(dir, 'test.html'), stub: path.join(dir, 'stub.js') };
  fs.writeFileSync(files.main, grab('MAIN_HTML')); fs.writeFileSync(files.test, grab('TEST_HTML'));
  // the real device would answer these; here they just never do
  fs.writeFileSync(files.stub, "window.WebSocket=function(){this.close=function(){}};window.fetch=function(){return new Promise(function(){})};");
  const app = await electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--user-data-dir=' + fs.mkdtempSync(path.join(os.tmpdir(), 'hc-wu-'))] });
  await app.firstWindow();
  const open = async (f) => {
    await app.evaluate(async ({ BrowserWindow }, a) => { const w = new BrowserWindow({ show: !!a.shots, width: 900, height: 900, webPreferences: { contextIsolation: false, sandbox: false, preload: a.stub } }); await w.loadFile(a.f); }, { f, stub: files.stub, shots: !!process.env.SHOTS });
    for (let i = 0; i < 100; i++) { const pg = app.windows().find((w) => w.url().endsWith(path.basename(f))); if (pg) { await sleep(300); return pg; } await sleep(50); }
    throw new Error('window did not open');
  };
  let fails = 0;
  const t = async (name, fn) => { try { await fn(); console.log('  ok   ' + name); } catch (e) { fails++; console.log('  FAIL ' + name + '\n       ' + (e.message || e)); } };
  const desktop = async (pg, kinds) => pg.evaluate(([src, ks]) => { const f = new Function(src + '; return waveSvg;')(); return Object.fromEntries(ks.map((k) => [k, f(k).querySelector('polyline').getAttribute('points')])); }, [waveSrc, kinds]);

  const main = await open(files.main), test = await open(files.test);
  await t('main page: WAIL / ATTACK / FAST WAIL buttons draw the same waveforms as the desktop app', async () => {
    const web = await main.evaluate(() => Object.fromEntries([...document.querySelectorAll('.btn svg.wf')].map((s) => [s.dataset.wf, s.querySelector('polyline') && s.querySelector('polyline').getAttribute('points')])));
    assert.deepStrictEqual(Object.keys(web).sort(), ['attack', 'fastwail', 'wail']);
    const want = await desktop(main, ['wail', 'attack', 'fastwail']);
    for (const k of Object.keys(want)) assert.strictEqual(web[k], want[k], k + ' differs from the desktop dashboard');
  });
  await t('test page: START GROWL TEST draws the same square wave', async () => {
    const web = await test.evaluate(() => document.querySelector('.gbtn svg.wf polyline').getAttribute('points'));
    assert.strictEqual(web, (await desktop(test, ['growl'])).growl);
  });
  await t('icons sit above the label, MANUAL has none, hold-to-confirm fill untouched, icons ignore the pointer', async () => {
    const r = await main.evaluate(() => {
      const out = {};
      for (const id of ['bWail', 'bAttack', 'bFastWail']) { const b = document.getElementById(id); const kids = [...b.children].map((c) => c.className.baseVal !== undefined ? 'svg' : c.className);
        out[id] = { order: kids.join(','), pe: getComputedStyle(b.querySelector('svg.wf')).pointerEvents, stroke: getComputedStyle(b.querySelector('polyline')).stroke, fill: getComputedStyle(b.querySelector('polyline')).fill }; }
      out.manual = !!document.getElementById('bm').querySelector('svg.wf');
      return out;
    });
    for (const id of ['bWail', 'bAttack', 'bFastWail']) { assert.strictEqual(r[id].order, 'hfill,svg,bl,bc', id + ' child order'); assert.strictEqual(r[id].pe, 'none'); assert.strictEqual(r[id].fill, 'none'); assert.strictEqual(r[id].stroke, 'rgb(255, 255, 255)'); }
    assert.strictEqual(r.manual, false);
    // the page script still got far enough to arm the buttons even though the icons were added before it
    assert.ok(await main.evaluate(() => typeof armHold === 'function' && typeof drawWaves === 'function'));
  });
  await t('shapes: wail rises monotonically, attack has 2 humps, fast wail 3, growl is a 2-level square wave', async () => {
    const pts = await main.evaluate(() => Object.fromEntries([...document.querySelectorAll('.btn svg.wf')].map((s) => [s.dataset.wf, s.querySelector('polyline').getAttribute('points').split(' ').map((p) => parseFloat(p.split(',')[1]))])));
    const w = pts.wail; for (let i = 1; i < w.length; i++) assert.ok(w[i] <= w[i - 1] + 1e-6); assert.ok(w[0] > 25 && w[w.length - 1] < 8);
    const humps = (ys) => { let n = 0, up = false; for (const y of ys) { if (y < 18 && !up) { n++; up = true; } if (y >= 18) up = false; } return n; };
    assert.strictEqual(humps(pts.attack), 2); assert.strictEqual(humps(pts.fastwail), 3);
    const g = (await test.evaluate(() => document.querySelector('.gbtn svg.wf polyline').getAttribute('points'))).split(' ').map((p) => Math.round(parseFloat(p.split(',')[1])));
    assert.deepStrictEqual([...new Set(g)].sort((a, b) => a - b), [5, 31]);
  });
  if (process.env.SHOTS) {
    const sh = async (pg, sel, n) => { const png = await pg.locator(sel).first().screenshot(); fs.writeFileSync(path.join(process.env.SHOTS, n), png); };
    await sh(main, '.ctrl', 'web-modes.png'); await sh(test, '.growlcard', 'web-growl.png');
  }
  await app.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall web-icon checks passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
