'use strict';
// Plays one notification sound in a hidden window, then sets the title to "done" so main.js can close it.
(function () {
  const q = new URLSearchParams(location.search);
  const finish = () => { document.title = 'done'; };
  try {
    const a = new Audio(q.get('src'));
    a.volume = Math.min(1, Math.max(0, Number(q.get('vol'))));
    a.addEventListener('ended', finish);
    a.addEventListener('error', finish);
    a.play().catch(finish);
  } catch (_) { finish(); }
})();
