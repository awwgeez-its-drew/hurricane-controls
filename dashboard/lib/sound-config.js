'use strict';
// Notification sound settings (Windows app). Pure logic, no Electron, so it can be unit tested.
//
// Each notification category has one choice:
//   a bundled sound id (files live in dashboard/sounds/), 'system' (Windows' own toast sound),
//   'off' (silent), or 'custom' (a file the user picked; it is copied into the app's data folder).

const BUNDLED = [
  { id: 'siren', label: 'Siren', file: 'siren.wav' },
  { id: 'alert', label: 'Alert', file: 'alert.wav' },
  { id: 'link', label: 'Link', file: 'link.wav' },
  { id: 'caution', label: 'Caution', file: 'caution.wav' },
  { id: 'chime', label: 'Chime', file: 'chime.wav' },
];
const CATS = ['siren', 'alerts', 'boards', 'problems'];
const DEFAULT_CHOICE = { siren: 'siren', alerts: 'alert', boards: 'link', problems: 'caution' };
// Notifications that belong to no category (the test button, the "still running" notice) use this one.
const FALLBACK_CAT = 'alerts';
const MAX_CUSTOM_BYTES = 5 * 1024 * 1024;
const CUSTOM_EXT = ['.wav', '.mp3', '.ogg'];

const isBundled = (id) => BUNDLED.some((b) => b.id === id);
const validId = (id) => id === 'system' || id === 'off' || id === 'custom' || isBundled(id);
// A stored custom file name is a plain file name inside the data folder: no separators, no "..".
const safeFileName = (n) => typeof n === 'string' && /^[A-Za-z0-9][A-Za-z0-9._ -]{0,100}$/.test(n) && !n.includes('..') && CUSTOM_EXT.includes(n.slice(n.lastIndexOf('.')).toLowerCase());

function defaults() {
  const d = { volume: 0.8 };
  for (const c of CATS) d[c] = { id: DEFAULT_CHOICE[c] };
  return d;
}

// Merge untrusted input (config.json or an IPC patch) over `base`, keeping only valid values.
function sanitize(raw, base) {
  const out = JSON.parse(JSON.stringify(base || defaults()));
  if (!raw || typeof raw !== 'object') return out;
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) out.volume = Math.min(1, Math.max(0, raw.volume));
  for (const c of CATS) {
    const r = raw[c];
    if (!r || typeof r !== 'object' || !validId(r.id)) continue;
    if (r.id === 'custom') {
      if (!safeFileName(r.file)) continue;
      out[c] = { id: 'custom', file: r.file, name: typeof r.name === 'string' ? r.name.slice(0, 80) : r.file };
    } else out[c] = { id: r.id };
  }
  return out;
}

// What should happen for a notification in `cat`?
//   { kind: 'system' }                         Windows plays its normal toast sound
//   { kind: 'silent' }                         no sound at all
//   { kind: 'file', file, custom, id, volume } we play it ourselves (toast is silent)
function resolve(sound, cat) {
  const s = sound || defaults();
  const choice = s[CATS.includes(cat) ? cat : FALLBACK_CAT] || { id: 'system' };
  if (choice.id === 'system') return { kind: 'system', id: 'system' };
  if (choice.id === 'off') return { kind: 'silent', id: 'off' };
  if (choice.id === 'custom') return { kind: 'file', custom: true, file: choice.file, id: 'custom', volume: s.volume };
  const b = BUNDLED.find((x) => x.id === choice.id);
  return b ? { kind: 'file', custom: false, file: b.file, id: b.id, volume: s.volume } : { kind: 'system', id: 'system' };
}

module.exports = { BUNDLED, CATS, DEFAULT_CHOICE, FALLBACK_CAT, MAX_CUSTOM_BYTES, CUSTOM_EXT, defaults, sanitize, resolve, safeFileName, validId };
