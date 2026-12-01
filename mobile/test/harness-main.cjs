// Electron main for the phone UI tests: a phone-sized window that loads the built www/ with the
// native bridge replaced by test stand-ins (see harness-preload.cjs). Not shipped.
const { app, BrowserWindow, ipcMain } = require('electron');
const http = require('http');
const path = require('path');

app.whenReady().then(() => {
  // Native HTTP stand-in: same contract as Capacitor's (no CORS, headers untouched, no redirects).
  ipcMain.handle('hc-http', (_e, { method, url, headers = {}, body, timeout = 5000 }) => new Promise((resolve, reject) => {
    const u = new URL(url);
    let payload = null;
    const h = { ...headers };
    if (body !== undefined && body !== null) { payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); h['Content-Length'] = payload.length; }
    const req = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method, headers: h, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const out = { ...res.headers };
        if (res.headers['set-cookie']) out['Set-Cookie'] = res.headers['set-cookie'].join(', ');
        resolve({ status: res.statusCode, headers: out, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.setTimeout(timeout, () => req.destroy(new Error('Timed out')));
    req.on('error', (e) => reject(new Error(e.message)));
    req.end(payload);
  }));
  const w = new BrowserWindow({
    width: 390, height: 844, useContentSize: true, backgroundColor: '#0e1116',
    webPreferences: { preload: path.join(__dirname, 'harness-preload.cjs'), contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  w.loadFile(path.join(process.env.HC_WWW, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
