// Loaded before the shared UI scripts. Builds `window.hc` from the real Capacitor plugins, or from
// `window.__HC_TEST__` when the test harness provides stand-ins (so the same bundle is tested).
import { CapacitorHttp } from '@capacitor/core';
import { App } from '@capacitor/app';
import { BiometricAuth, AndroidBiometryStrength } from '@aparajita/capacitor-biometric-auth';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { createHc, mapBiometryError } from './hc.js';
import { installMobileUi } from './mobile-ui.js';
import { installNtfyCard } from './ntfy-card.js';

/* global __APP_VERSION__ */

// Native HTTP: no CORS, plain http:// allowed, and we set the Cookie header ourselves (the boards'
// session cookie), exactly as the Windows app does. A JSON body is passed as an object.
const capacitorTransport = {
  async request({ method, url, headers, body, timeout }) {
    const opts = { url, method, headers, connectTimeout: timeout, readTimeout: timeout, responseType: 'text', disableRedirects: true };
    if (body !== undefined && body !== null) opts.data = body;
    const r = await CapacitorHttp.request(opts);
    const text = typeof r.data === 'string' ? r.data : (r.data == null ? '' : JSON.stringify(r.data));
    return { status: r.status, headers: r.headers || {}, text };
  },
};

let prefixSet = null;
const withPrefix = () => (prefixSet || (prefixSet = SecureStorage.setKeyPrefix('hc_')));
const secureStorage = {
  async get(key) { await withPrefix(); try { const v = await SecureStorage.get(key, false); return v == null ? null : String(v); } catch (_) { return null; } },
  async set(key, value) { await withPrefix(); await SecureStorage.set(key, value, false); },
  async remove(key) { await withPrefix(); await SecureStorage.remove(key); },
};

const biometric = {
  async check() {
    try { const r = await BiometricAuth.checkBiometry(); return { available: !!(r.isAvailable || r.deviceIsSecure) }; } catch (_) { return { available: false }; }
  },
  async authenticate(reason) {
    try {
      await BiometricAuth.authenticate({
        reason, cancelTitle: 'Cancel', allowDeviceCredential: true,
        androidTitle: 'Hurricane Controls', androidSubtitle: reason, androidConfirmationRequired: false,
        androidBiometryStrength: AndroidBiometryStrength.weak,
      });
      return { ok: true };
    } catch (e) {
      return mapBiometryError(e && e.code, e && e.message);
    }
  },
};

const test = window.__HC_TEST__;
const hc = createHc({
  transport: test ? test.transport : capacitorTransport,
  secure: test ? test.secure : secureStorage,
  biometric: test ? test.biometric : biometric,
  platform: 'android',
  version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0',
});
window.hc = hc;
window.hcMobile = { extendSystemPage: (node) => installNtfyCard(node, { test: test && test.ntfy }) };

installMobileUi({ hc, App: test ? null : App });
