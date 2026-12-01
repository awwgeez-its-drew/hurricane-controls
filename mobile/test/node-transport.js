// A transport for tests that talks to the mock boards with Node's http module, the way Capacitor's
// native HTTP would (no CORS, headers passed through untouched, redirects not followed).
import http from 'node:http';

export const nodeTransport = {
  request({ method, url, headers = {}, body, timeout = 5000 }) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      let payload = null;
      const h = { ...headers };
      if (body !== undefined && body !== null) {
        payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
        h['Content-Length'] = payload.length;
      }
      const req = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method, headers: h, agent: false }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const headersOut = { ...res.headers };
          if (res.headers['set-cookie']) headersOut['Set-Cookie'] = res.headers['set-cookie'].join(', ');
          resolve({ status: res.statusCode, headers: headersOut, text: Buffer.concat(chunks).toString('utf8') });
        });
      });
      req.setTimeout(timeout, () => req.destroy(new Error('Timed out')));
      req.on('error', reject);
      req.end(payload);
    });
  },
};
