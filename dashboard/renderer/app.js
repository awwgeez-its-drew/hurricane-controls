'use strict';
(async function main() {
  const pagesRoot = $('#pages');
  const pages = {};
  let current = 'overview';
  let state = { siren: null, ww: null };

  function go(name) {
    if (current && pages[current] && pages[current].onHide) pages[current].onHide();
    current = name;
    $$('#side button[data-page]').forEach((b) => b.classList.toggle('on', b.dataset.page === name));
    for (const [k, p] of Object.entries(pages)) p.node.classList.toggle('on', k === name);
    if (pages[name].onShow) pages[name].onShow();
    renderTop();
    pages[name].render(state);
  }

  pages.overview = pageOverview(go);
  pages.siren = pageSiren();
  pages.ww = pageWW();
  pages.system = pageSystem();
  // App Settings is the Windows app's own page; the Android app has no such tab.
  if (hc.notifyGet) pages.app = pageApp(); else $('#navBottom').hidden = true;
  for (const p of Object.values(pages)) pagesRoot.append(p.node);
  $$('#side button[data-page]').forEach((b) => b.addEventListener('click', () => go(b.dataset.page)));

  // Global STOP (always visible).
  armHold($('#gStop'), 400, doStop);

  function renderTop() {
    const s = state.siren, w = state.ww;
    if (state.auth) Object.assign(AUTH, state.auth);
    const chip = $('#authChip');
    chip.hidden = !AUTH.required;
    if (AUTH.required) {
      const left = Math.max(0, Math.ceil((AUTH.until - Date.now()) / 1000));
      chip.className = 'chip authchip ' + (left ? 'unlocked' : 'locked');
      chip.textContent = left ? '\uD83D\uDD13 Unlocked ' + fmtClock(left) + ' - click to lock' : '\uD83D\uDD12 Locked - click to unlock';
      chip.title = left ? 'Lock the controls now' : ((IS_ANDROID ? 'Unlock with your fingerprint, face or screen lock' : 'Sign in with Windows') + ' to start the siren or change settings (STOP is always available)');
    }
    $('#topSiren').replaceChildren(el('i', { class: 'dot ' + connDot(s) }), 'Siren: ' + (s ? CONN_TEXT[s.conn] : '…'));
    $('#topWw').replaceChildren(el('i', { class: 'dot ' + connDot(w) }), 'Weather Watcher: ' + (w ? CONN_TEXT[w.conn] : '…'));
    $('#navDotSiren').className = 'dot ' + connDot(s);
    $('#navDotWw').className = 'dot ' + connDot(w);
    const d = sirenOnline(s) ? s.data.status : null;
    // Alerts live in the Overview banner; on other pages show a compact, clickable count.
    const alerts = (w && w.conn === 'online' && w.data && w.data.status && w.data.status.currentAlerts) || [];
    const box = $('#topAlerts');
    if (!alerts.length || current === 'overview') { box.replaceChildren(); return; }
    const sev = topSeverity(alerts);
    box.replaceChildren(el('button', { class: 'chip alertchip ' + sev, title: 'Open the Overview', onclick: () => go('overview'), text: '\u26A0 ' + alerts.length + ' active alert' + (alerts.length === 1 ? '' : 's') + ' - ' + alerts.map(alertName).join(', ') }));
  }

  function render() {
    renderTop();
    pages[current].render(state);
  }

  $('#authChip').addEventListener('click', () => { if (authLocked()) unlockInteractive(); else hc.lock(); });
  setInterval(renderTop, 1000);   // countdown + re-lock display
  hc.onState((st) => { state = st; render(); });
  state = await hc.state();
  const cfg = await hc.cfgGet();
  $('#appVer').textContent = 'Dashboard v' + (await hc.info()).version;
  if (hc.checkUpdate) {   // Windows app only: quietly look for a newer release at startup
    const u = await hc.checkUpdate();
    if (u && u.ok && u.available) { const b = $('#updBtn'); b.textContent = 'Update available: v' + u.latest; b.title = 'Open the download page'; b.hidden = false; b.onclick = () => hc.openRelease(u.url); }
  }
  go(cfg.siren.host || cfg.ww.host ? 'overview' : 'system');
  render();
})();
