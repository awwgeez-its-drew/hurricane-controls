// "Phone alerts" card on the Setup page (Android only): configures the built-in ntfy receiver, which
// runs as a native foreground service (android/.../NtfyService.java) so alerts arrive while the app is
// closed. This file is only the settings UI; the receiver itself is native.
//
// Native plugin "HcNtfy":
//   getConfig()        -> {enabled, server, topic, hasToken}
//   setConfig({enabled, server, topic, token?})   token omitted = keep, "" = clear
//   status()           -> {state:'stopped'|'connecting'|'listening'|'error', detail, lastMessageAt,
//                          notificationsAllowed, batteryRestricted}
//   requestNotificationPermission() -> {granted}
//   requestBatteryExemption()       (opens the system dialog)
//   sendLocalTest()                 (posts a test notification on this phone, no server involved)
//   openNtfyApp({server, topic})    (deep link into the official ntfy app)
import { registerPlugin } from '@capacitor/core';

/* global el, toast, hc */

const REAL = registerPlugin('HcNtfy');

export function installNtfyCard(pageNode, { test } = {}) {
  const P = test || REAL;
  const enabled = el('input', { type: 'checkbox', id: 'ntfyOn' });
  const server = el('input', { type: 'text', placeholder: 'https://ntfy.sh', autocomplete: 'off', autocapitalize: 'off' });
  const topic = el('input', { type: 'text', placeholder: 'your-topic', autocomplete: 'off', autocapitalize: 'off' });
  const token = el('input', { type: 'password', placeholder: '(none)', autocomplete: 'off' });
  const status = el('span', { class: 'chip' });
  const detail = el('p', { class: 'hint' });
  const permRow = el('div', { class: 'row' });
  const msg = el('span', { class: 'msg' });
  let hasToken = false;
  let busy = false;

  const field = (label, input, hint) => el('div', { class: 'field' }, el('label', { text: label }), input, hint ? el('div', { class: 'sub', text: hint }) : null);

  async function refresh() {
    let s;
    try { s = await P.status(); } catch (e) { status.replaceChildren('Receiver unavailable'); return; }
    const dot = { listening: 'ok', connecting: 'warn pulse', error: 'bad', stopped: '' }[s.state] || '';
    const word = { listening: 'Listening', connecting: 'Connecting…', error: 'Problem', stopped: 'Stopped' }[s.state] || s.state;
    status.replaceChildren(el('i', { class: 'dot ' + dot }), word);
    const last = s.lastMessageAt ? 'Last alert received ' + new Date(s.lastMessageAt * 1000).toLocaleString() + '. ' : 'No alert received yet. ';
    detail.textContent = (s.detail ? s.detail + ' ' : '') + (s.state === 'listening' ? last : '');
    const rows = [];
    rows.push(el('span', { class: 'chip' }, el('i', { class: 'dot ' + (s.notificationsAllowed ? 'ok' : 'bad') }), s.notificationsAllowed ? 'Notifications allowed' : 'Notifications blocked'));
    if (!s.notificationsAllowed) {
      rows.push(el('button', { class: 'btn small', text: 'Allow notifications', onclick: async () => {
        const r = await P.requestNotificationPermission();
        toast(r && r.granted ? 'Notifications allowed' : 'Not allowed. Turn them on in Android Settings > Apps > Hurricane Controls', r && r.granted ? 'ok' : 'er');
        refresh();
      } }));
    }
    rows.push(el('span', { class: 'chip' }, el('i', { class: 'dot ' + (s.batteryRestricted ? 'warn' : 'ok') }), s.batteryRestricted ? 'Battery: may be stopped in the background' : 'Battery: allowed to run in the background'));
    if (s.batteryRestricted) {
      rows.push(el('button', { class: 'btn small', text: 'Allow in background', onclick: () => P.requestBatteryExemption() }));
    }
    permRow.replaceChildren(...rows);
  }

  async function load() {
    try {
      const c = await P.getConfig();
      enabled.checked = !!c.enabled; server.value = c.server || 'https://ntfy.sh'; topic.value = c.topic || '';
      hasToken = !!c.hasToken; token.placeholder = hasToken ? '(saved - leave blank to keep)' : '(none)';
    } catch (_) { /* receiver not available */ }
    refresh();
  }

  async function save() {
    if (busy) return;
    busy = true; msg.className = 'msg'; msg.textContent = 'Saving…';
    try {
      const cfg = { enabled: enabled.checked, server: server.value.trim() || 'https://ntfy.sh', topic: topic.value.trim() };
      if (cfg.enabled && !cfg.topic) { msg.className = 'msg er'; msg.textContent = 'Enter the topic first'; return; }
      if (!/^https?:\/\/[^/\s]+/i.test(cfg.server)) { msg.className = 'msg er'; msg.textContent = 'The server must start with https:// (or http://)'; return; }
      if (token.value) cfg.token = token.value;
      await P.setConfig(cfg);
      token.value = '';
      msg.className = 'msg ok'; msg.textContent = cfg.enabled ? 'Saved. Listening for alerts.' : 'Saved. Alerts on this phone are off.';
      await load();
    } catch (e) {
      msg.className = 'msg er'; msg.textContent = 'Could not save: ' + (e && e.message || e);
    } finally { busy = false; }
  }

  const card = el('section', { class: 'card stack', id: 'ntfyCard' },
    el('header', null, el('h2', { text: 'Phone alerts (ntfy)' }), status),
    el('p', { class: 'hint', text: 'Shows the Weather Watcher\'s ntfy push notifications on this phone, even when the app is closed. It keeps a small background connection to your ntfy topic, so Android shows a permanent "Listening for alerts" notification.' }),
    el('div', { class: 'field check' }, enabled, el('div', null, el('label', { for: 'ntfyOn', text: 'Receive alerts on this phone' }))),
    el('div', { class: 'fgrid' },
      field('ntfy server', server), field('Topic', topic),
      field('Access token (only for a protected topic)', token, 'Stored encrypted on this phone. Leave blank if your topic is public.')),
    el('div', { class: 'row' },
      el('button', { class: 'btn', text: 'Fill from Weather Watcher', onclick: async () => {
        msg.className = 'msg'; msg.textContent = 'Reading the Weather Watcher…';
        const r = await hc.req('ww', 'GET', '/settings-data');
        if (r.status !== 200 || !r.json) { msg.className = 'msg er'; msg.textContent = r.error || 'Could not read the Weather Watcher (is it connected, with the right password?)'; return; }
        server.value = r.json.ntfyServer || 'https://ntfy.sh'; topic.value = r.json.ntfyTopic || '';
        msg.className = 'msg ok';
        msg.textContent = (r.json.ntfyEnabled ? 'Filled in. ' : 'Filled in, but push notifications are switched off on the Weather Watcher. ') +
          (r.json.ntfyHasToken ? 'It uses an access token: enter that token here too.' : 'Press Save.');
      } }),
      el('button', { class: 'btn primary', text: 'Save', onclick: save })),
    msg, detail, permRow,
    el('div', { class: 'row' },
      el('button', { class: 'btn', text: 'Test on this phone', onclick: async () => {
        try { await P.sendLocalTest(); toast('Test notification sent', 'ok'); } catch (e) { toast('Could not post a notification: ' + (e && e.message || e), 'er'); }
      } }),
      el('button', { class: 'btn', text: 'Send a test from the Weather Watcher', onclick: async () => {
        const r = await hc.req('ww', 'POST', '/ntfy-test');
        toast(r.status === 200 ? 'Test push requested. It should arrive in a few seconds' : (r.error || 'Failed'), r.status === 200 ? 'ok' : 'er');
      } }),
      el('button', { class: 'btn', text: 'Open in the ntfy app', onclick: async () => {
        try { await P.openNtfyApp({ server: server.value.trim() || 'https://ntfy.sh', topic: topic.value.trim() }); } catch (e) { toast('Could not open the ntfy app', 'er'); }
      } })),
    el('p', { class: 'hint', text: 'Tip: the official ntfy app uses Google push and is the more dependable of the two. Subscribing it to the same topic is a good backup.' }));

  pageNode.append(card);
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 3000);
  load();
}
