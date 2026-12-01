// Defines window.__HC_TEST__ before the page's scripts run: the stand-ins src/entry.js uses instead
// of the real Capacitor plugins. Tests read/steer it through page.evaluate().
const { ipcRenderer } = require('electron');

const store = new Map();
if (process.env.HC_TEST_CONFIG) store.set('config', process.env.HC_TEST_CONFIG);

const state = { bioMode: process.env.HC_TEST_BIO || 'allow', bioCalls: 0, ntfyCalls: [],
  ntfy: { enabled: false, server: 'https://ntfy.sh', topic: '', hasToken: false, allowed: false, batteryRestricted: true } };

window.__HC_TEST__ = {
  state,
  transport: { request: (o) => ipcRenderer.invoke('hc-http', o) },
  secure: { get: async (k) => (store.has(k) ? store.get(k) : null), set: async (k, v) => { store.set(k, v); }, remove: async (k) => { store.delete(k); } },
  biometric: {
    check: async () => ({ available: true }),
    authenticate: async () => {
      state.bioCalls++;
      if (state.bioMode === 'allow') return { ok: true };
      return { ok: false, reason: 'cancelled', message: 'Unlock was cancelled - nothing was sent' };
    },
  },
  // stand-in for the native "HcNtfy" plugin
  ntfy: {
    async getConfig() { const n = state.ntfy; return { enabled: n.enabled, server: n.server, topic: n.topic, hasToken: n.hasToken }; },
    async setConfig(c) { state.ntfyCalls.push(['setConfig', JSON.parse(JSON.stringify(c))]); const n = state.ntfy; n.enabled = !!c.enabled; n.server = c.server; n.topic = c.topic; if (c.token !== undefined) n.hasToken = c.token !== ''; },
    async status() { const n = state.ntfy; return { state: n.enabled ? 'listening' : 'stopped', detail: '', lastMessageAt: 0, notificationsAllowed: n.allowed, batteryRestricted: n.batteryRestricted }; },
    async requestNotificationPermission() { state.ntfyCalls.push(['requestNotificationPermission']); state.ntfy.allowed = true; return { granted: true }; },
    async requestBatteryExemption() { state.ntfyCalls.push(['requestBatteryExemption']); state.ntfy.batteryRestricted = false; },
    async sendLocalTest() { state.ntfyCalls.push(['sendLocalTest']); },
    async openNtfyApp(o) { state.ntfyCalls.push(['openNtfyApp', o]); },
  },
};
