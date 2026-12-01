// Phone layout wiring that CSS alone can't do: the sidebar becomes a bottom tab bar, the app goes
// quiet in the background, and the back button steps back before it exits.
export function installMobileUi({ hc, App }) {
  const side = document.getElementById('side');
  const main = document.getElementById('main');
  const stop = document.getElementById('gStop');
  document.documentElement.classList.add('mobile');
  if (side && main && stop) main.insertBefore(side, stop);        // tabs sit just above the STOP bar

  // Short tab labels (the full names don't fit four across).
  const labels = { overview: 'Overview', siren: 'Siren', ww: 'Weather', system: 'Setup' };
  document.querySelectorAll('#nav button').forEach((b) => {
    const text = labels[b.dataset.page];
    if (!text) return;
    const dot = b.querySelector('i');
    b.textContent = text;
    if (dot) b.append(dot);
  });

  // Don't poll the boards while the app is in the background; resume (and re-poll at once) on return.
  const sync = () => (document.hidden ? hc.pause() : hc.resume());
  document.addEventListener('visibilitychange', sync);

  // Long-press on a hold button must not open the system context menu.
  document.addEventListener('contextmenu', (e) => { if (e.target.closest && e.target.closest('.hold, .stopbar')) e.preventDefault(); });

  if (App) {
    App.addListener('pause', () => hc.pause());
    App.addListener('resume', () => hc.resume());
    App.addListener('backButton', () => {
      const open = document.getElementById('modal');
      if (open && !open.hidden) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return; }
      const on = document.querySelector('#nav button.on');
      if (on && on.dataset.page !== 'overview') document.querySelector('#nav button[data-page=overview]').click();
      else App.exitApp();
    });
  }
}
